package com.hqbot.android.claw

import org.json.JSONObject

/**
 * text is the complete visible reply for this run, including on replacement and terminal frames.
 * Replace the displayed text even when it is empty. Tool steps can be keyed by tool.id.
 */
data class ClawUpdate(
    val agentId: String,
    val sessionKey: String,
    val runId: String,
    val state: String,
    val text: String,
    val tool: ClawTool? = null,
    val error: String? = null,
    val usage: ClawUsage? = null,
) {
    val terminal: Boolean get() = state in terminalStates
}

/** All state is owned by a single ClawClient and guarded by its lock. */
internal class ClawStream {
    class Turn(val id: String) {
        private val rawBuffer = StringBuilder()
        var raw: String
            get() = rawBuffer.toString()
            set(value) {
                rawBuffer.setLength(0)
                rawBuffer.append(value)
            }
        val rawLength: Int get() = rawBuffer.length
        fun appendRaw(chunk: String) {
            rawBuffer.append(chunk)
        }
        fun rawPrefixMatches(candidate: String): Boolean {
            if (candidate.length < rawBuffer.length) return false
            for (i in 0 until rawBuffer.length) {
                if (candidate[i] != rawBuffer[i]) return false
            }
            return true
        }
        var visible = ""
        var seq = -1L
        var toolSeq = -1L
        fun snapshot() = ClawRun(id, visible)
    }

    class Room(var session: ClawSession) {
        var opened = false
        var reading = 0L
        var revision = 0L
        var sending: String? = null
        var editing = false
        var uncertain = false
        var runningWithoutId = false
        var turn: Turn? = null

        fun writable(allowArchived: Boolean = false) {
            if (!opened || uncertain || reading != 0L) changed()
            if (session.readOnly || (session.archived && !allowArchived)) forbidden()
        }

        fun idle() {
            if (turn != null || runningWithoutId || sending != null || editing)
                throw ClawException("BUSY", "Wait for this OpenClaw reply to finish before continuing.")
        }
    }

    val rooms = mutableMapOf<String, Room>()
    private val finished = linkedMapOf<String, String>()

    fun clear() {
        rooms.clear()
        finished.clear()
    }

    fun completed(room: Room, id: String): Boolean = finished[id] == room.session.key

    fun start(room: Room, id: String): Turn? {
        if (!validRunId(id) || id in finished) return null
        room.turn?.let { return it.takeIf { it.id == id } }
        if (rooms.values.any { it !== room && (it.turn?.id == id || it.sending == id) }) return null
        room.runningWithoutId = false
        room.revision++
        return Turn(id).also { room.turn = it }
    }

    fun finish(room: Room) {
        val id = room.turn?.id ?: return
        finished[id] = room.session.key
        if (finished.size > 256) finished.remove(finished.keys.first())
        room.revision++
        room.turn = null
        room.runningWithoutId = false
    }

    /** A delayed history response must not resurrect a run that finished during the read. */
    fun restore(room: Room, page: ClawHistory, data: JSONObject, before: Long): ClawHistory {
        val replaced = page.session.sessionId != null && room.session.sessionId != null &&
            page.session.sessionId != room.session.sessionId
        if (replaced) finish(room)
        if (replaced || room.revision == before) {
            val pending = page.inFlight
            if (pending != null && !completed(room, pending.runId)) {
                if (room.turn?.id != pending.runId) finish(room)
                val turn = start(room, pending.runId)
                val raw = ClawText.text(data.optJSONObject("inFlightRun"))
                if (turn != null && turn.rawPrefixMatches(raw)) {
                    turn.raw = raw
                    turn.visible = pending.text
                }
                room.runningWithoutId = turn == null
            } else if (pending != null) {
                // A late page about an already completed turn must not replace a newer active turn.
                room.runningWithoutId = false
            } else {
                val explicit = data.optJSONObject("sessionInfo").flag("hasActiveRun")
                if (explicit == false) finish(room)
                room.runningWithoutId = room.turn == null && (explicit ?: page.session.running)
            }
        }
        room.opened = true
        room.uncertain = false
        room.session = page.session.copy(running = room.turn != null || room.runningWithoutId)
        return page.copy(session = room.session, inFlight = room.turn?.snapshot())
    }

    fun receive(name: String, payload: JSONObject): ClawUpdate? {
        if (name != "chat" && name != "agent") return null
        val id = payload.str("runId")
        if (!validRunId(id) || id in finished) return null
        val data = payload.optJSONObject("data")
        val key = payload.str("sessionKey").ifEmpty { data.str("sessionKey") }
        val room = if (key.isEmpty()) rooms.values.singleOrNull { it.turn?.id == id || it.sending == id }
            else rooms[key]
        if (room == null) return null
        val session = room.session
        fun matches(row: JSONObject?): Boolean = row == null ||
            (row.belongs(session.agentId, session.key, session.sessionId) && (row.isNull("runId") || row.str("runId") == id))
        if (!matches(payload) || !matches(data)) return null
        val seq = payload.number("seq")
        if (payload.has("seq") && seq == null) return null
        if (name == "agent") {
            if (payload.str("stream") != "tool" || data == null || ClawText.hidden(payload) || ClawText.hidden(data) ||
                ClawText.projected(payload)) return null
            val phase = when (data.str("phase")) {
                "start" -> "start"
                "update", "progress" -> "progress"
                "end", "complete", "result" -> "complete"
                else -> return null
            }
            val tool = ClawCodec.tool(data, phase)
            if (!validRunId(tool.id)) return null
            val turn = start(room, id) ?: return null
            if (seq != null && seq <= turn.toolSeq) return null
            if (seq != null) turn.toolSeq = seq
            return ClawUpdate(session.agentId, session.key, id, "tool", turn.visible, tool = tool)
        }
        val state = payload.str("state")
        val partial = state == "delta" || state == "status"
        if (!partial && state !in terminalStates) return null
        val message = payload.optJSONObject("message")
        if (!matches(message)) return null
        val withheld = ClawText.hidden(payload) || ClawText.hidden(message)
        if (withheld && (partial || (room.turn?.id != id && room.sending != id))) return null
        val turn = start(room, id) ?: return null
        val snapshot = when {
            withheld -> ""
            ClawText.projected(payload) -> ClawText.text(payload)
            state == "error" && message?.let { ClawText.projected(it) } != true -> null
            !payload.isNull("message") -> ClawText.text(payload.opt("message"))
            else -> null
        }
        if (partial) {
            if (seq != null && seq <= turn.seq) return null
            if (seq != null) turn.seq = seq
            if (state == "delta") {
                val chunk = payload.str("deltaText")
                val replace = payload.flag("replace") == true
                val length = snapshot?.length?.toLong() ?: (chunk.length.toLong() +
                    if (replace) 0 else turn.rawLength)
                if (length > 16L * MIB) tooLarge()
                when {
                    snapshot != null -> turn.raw = snapshot
                    replace -> turn.raw = chunk
                    else -> turn.appendRaw(chunk)
                }
                val visible = ClawText.reply(turn.raw, true)
                if (visible == turn.visible) return null
                turn.visible = visible
            }
            return ClawUpdate(session.agentId, session.key, id, state, turn.visible)
        }
        finish(room)
        val error = if (state != "error") null else when (payload.str("errorKind")) {
            "rate_limit" -> "OpenClaw reached a rate limit. Wait a moment before trying again."
            "context_length" -> "This chat reached the model’s context limit. Start a new chat."
            else -> "OpenClaw couldn’t finish this reply."
        }
        val usage = ClawCodec.usage(payload.optJSONObject("usage") ?: message?.optJSONObject("usage"))
        return ClawUpdate(session.agentId, session.key, id, state, ClawText.reply(snapshot ?: turn.raw),
            error = error, usage = usage)
    }
}
