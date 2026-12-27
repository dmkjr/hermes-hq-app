package com.hqbot.android.work

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import org.json.JSONObject

internal val laneOrder = listOf("blocked", "triage", "todo", "scheduled", "ready", "running", "review", "done")
internal val manualLanes = listOf("blocked", "triage", "todo", "ready", "done", "archived")
internal val laneHelp = mapOf(
    "blocked" to "Waiting for input, a dependency or a missing tool.",
    "triage" to "An idea waiting for review.",
    "todo" to "Waiting for other tasks to finish.",
    "scheduled" to "Waiting for its scheduled start.",
    "ready" to "A Bot can pick this up immediately.",
    "running" to "A Bot is working on this task.",
    "review" to "A Bot is checking the work.",
    "done" to "Open a card to see its result.",
    "needs_you" to "These cards wait for your answer, a tool or an assignee.",
    "find" to "Ideas and tasks that can’t start yet.",
    "build" to "Bots are working on these or will pick them up next.",
    "check" to "A Bot is checking the work.",
    "ship" to "Finished in the last seven days."
)

internal fun boardPath(tail: String, board: String): String {
    require(board.isNotBlank()) { "Select a board first." }
    return "$KANBAN/$tail${if ('?' in tail) "&" else "?"}board=${escaped(board)}"
}

internal val JSONObject.boardName: String get() = str("name").orNull() ?: str("slug").replace('-', ' ').human()
internal val JSONObject.cardInfo: String get() = parts(
    str("assignee").orNull() ?: "Unassigned", optInt("priority").takeIf { it > 0 }?.let { "Priority $it" },
    optInt("comment_count").takeIf { it > 0 }?.let { "$it ${if (it == 1) "comment" else "comments"}" }
)

internal fun JSONObject.cardSummary(): String = when {
    str("result").isNotEmpty() -> str("result")
    str("latest_summary").isNotEmpty() && !str("latest_summary").matches(Regex("""^status changed to \w+ \(dashboard/direct\)$""")) -> str("latest_summary")
    str("last_failure_error").isNotEmpty() -> str("last_failure_error")
    status == "blocked" -> when (str("block_kind")) {
        "needs_input" -> "Needs your input"
        "dependency" -> "Waiting on another task"
        "capability" -> "Missing a tool or skill"
        "transient" -> "Waiting to retry"
        else -> str("body")
    }
    else -> str("body")
}

internal class BoardSnapshot(
    val choices: List<JSONObject>, val slug: String, val raw: JSONObject,
    val people: List<String>, val fallback: String, val canWrite: Boolean,
    /** Hermes said no default Bot takes unassigned cards. */
    val unattended: Boolean = false
) {
    val selected = choices.single { it.str("slug") == slug }
    val cards = raw.rows("columns").flatMap { lane -> lane.rows("tasks").map {
        if (it.status.isEmpty()) it.copyJson().put("status", lane.str("name")) else it
    } }.filter { it.id.isNotBlank() && it.status != "archived" }
    val lanes = raw.rows("columns").map { it.str("name") }.filter { it.isNotBlank() && it != "archived" }.distinct()
        .sortedBy { laneOrder.indexOf(it).let { rank -> if (rank == -1) Int.MAX_VALUE else rank } }
    val owners = (people + cards.map { it.str("assignee") }).filter { it.isNotEmpty() }.distinct().sorted()

    fun filtered(query: String, assignee: String?): List<JSONObject> = cards.filter { t ->
        (assignee == null || assignee == t.str("assignee")) &&
            (query.isBlank() || parts(t.title, t.str("body"), t.str("assignee"), t.id, t.cardSummary()).contains(query.trim(), true))
    }
}

internal data class CardForm(
    val title: String = "", val body: String = "", val priority: String = "0", val assignee: String = "",
    val start: String = "blocked", val skills: String = "", val goalMode: Boolean = false,
    val project: String = "", val hours: String = "", val reviewer: String = ""
) {
    fun validate(): String? = when {
        title.isBlank() -> "Enter a title."
        priority.toIntOrNull()?.let { it >= 0 } != true -> "Enter a whole priority number of zero or more."
        start !in setOf("blocked", "triage", "ready") -> "Choose a starting lane."
        hours.isNotBlank() && hours.trim().toIntOrNull() !in 1..72 -> "Choose a time limit from 1 to 72 hours."
        else -> null
    }

    fun editBody() = obj("title" to title.trim(), "body" to body.trim(), "priority" to priority.toInt())
    fun createBody() = editBody().apply {
        if (body.isBlank()) remove("body")
        put("triage", start != "ready")
        put("goal_mode", goalMode)
        if (assignee.isNotBlank()) put("assignee", assignee)
        if (skills.isNotBlank()) put("skills", array(skills.commaList()))
        putBuild(this)
    }

    /** The second card of a build. Hermes holds it until the first is done. */
    fun reviewBody(parent: String) = obj("title" to "Review: ${title.trim()}".take(240),
        "body" to "Review the finished work from “${title.trim()}”. Say what you checked. " +
            "Complete this card when the work is ready, or block it with what needs to change.",
        "assignee" to reviewer, "priority" to priority.toInt(), "parents" to array(listOf(parent))).also(::putBuild)

    private fun putBuild(card: JSONObject) {
        if (project.isNotBlank()) card.put("project_id", project)
        hours.trim().toIntOrNull()?.let { card.put("max_runtime_seconds", it * 3600) }
    }

    companion object {
        fun read(task: JSONObject) = CardForm(task.title, task.str("body"), task.optInt("priority").toString(), task.str("assignee"))
    }
}

internal data class CardReceipt(val card: JSONObject?, val warning: String? = null)

private val cardIdentity = setOf("id", "created_at", "title", "body", "assignee", "status", "priority", "started_at",
    "current_run_started_at", "updated_at", "rev", "skills", "goal_mode", "comment_count", "completed_at", "result",
    "current_run_id", "run_id", "worker_id", "claimed_by", "claimed_at", "board", "board_id")

internal fun cardUnchanged(saved: JSONObject, now: JSONObject) = cardIdentity.all { sameValue(saved.opt(it), now.opt(it)) }

internal fun canUndoCard(saved: JSONObject, detail: JSONObject): Boolean {
    val now = detail.optJSONObject("task") ?: return false
    val links = detail.optJSONObject("links")
    return saved.status in setOf("blocked", "triage") && saved.id.isNotBlank() && cardUnchanged(saved, now) &&
        now.str("started_at").isEmpty() && now.str("current_run_started_at").isEmpty() && now.optInt("comment_count") == 0 &&
        listOf("runs", "comments", "attachments", "link_tasks").all { (detail.optJSONArray(it)?.length() ?: 0) == 0 } &&
        links?.strings("parents").isNullOrEmpty() && links?.strings("children").isNullOrEmpty()
}

internal data class NewBoard(val name: String, val slug: String) {
    fun issue() = when {
        name.isEmpty() || name.length > 90 || name.any(Char::isISOControl) -> "Choose a board name of 1 to 90 characters."
        slug == "default" -> "The default board already exists."
        !slug.matches(Regex("[a-z][a-z0-9_-]{0,47}")) ->
            "Start with a lowercase letter. Use up to 48 lowercase letters, numbers, hyphens or underscores."
        else -> null
    }

    companion object {
        fun suggestion(name: String) = java.text.Normalizer.normalize(name.trim(), java.text.Normalizer.Form.NFD)
            .lowercase(java.util.Locale.ROOT).replace(Regex("\\p{M}"), "")
            .replace(Regex("[^a-z0-9]+"), "-").trim('-').let {
                if (it.firstOrNull()?.isDigit() == true) "board-" + it else it
            }.take(48).trimEnd('-')
    }
}

internal class BoardRepository(private val client: WorkClient) {
    suspend fun addBoard(form: NewBoard): String {
        require(!client.readOnly) { "This gateway is read-only." }
        require(form.issue() == null && form.name == form.name.trim()) { form.issue() ?: "Check the board name." }
        val current = client.request("$KANBAN/boards")
        if (current.readOnly()) throw WorkConflict("Boards are read-only.")
        require(current.optJSONArray("boards") != null) { "Refresh the board list and try again." }
        require(current.rows("boards").none { it.str("slug") == form.slug }) { "Choose a different board ID." }
        val receipt = client.request("$KANBAN/boards", "POST", obj("slug" to form.slug, "name" to form.name))
        val returned = receipt.optJSONObject("board") ?: receipt
        if (returned.has("slug") && returned.str("slug") != form.slug) unconfirmed("the new board")
        val fresh = client.request("$KANBAN/boards").rows("boards").singleOrNull { it.str("slug") == form.slug }
        if (fresh?.str("name") != form.name) unconfirmed("the new board")
        return form.slug
    }

    suspend fun fetch(preferred: String? = null): BoardSnapshot = coroutineScope {
        val catalog = client.request("$KANBAN/boards")
        val choices = catalog.rows("boards").filter { it.str("slug").isNotBlank() }
        val current = preferred?.takeIf { p -> choices.any { it.str("slug") == p } }
            ?: catalog.str("current").takeIf { c -> choices.any { it.str("slug") == c } }
            ?: choices.firstOrNull { it.optBoolean("is_current") }?.str("slug") ?: choices.firstOrNull()?.str("slug")
            ?: throw IllegalStateException("No shared boards are available. Create a board in Hermes and refresh.")
        val people = async { optionalRead { client.request("$KANBAN/profiles").rows("profiles").map { it.str("name") } } }
        val defaults = async { optionalRead { client.request("$KANBAN/orchestration") } }
        val raw = client.request(boardPath("board", current))
        require(raw.optJSONArray("columns") != null) { "HQ didn’t return this board. Refresh Kanban." }
        val roster = people.await().orEmpty().filter { it.isNotBlank() }.ifEmpty { client.profiles }
        val settings = defaults.await()
        val fallback = settings?.str("resolved_default_assignee").orEmpty().takeIf { it in roster }
            ?: client.primary.takeIf { it in roster } ?: roster.firstOrNull().orEmpty()
        BoardSnapshot(choices, current, raw, roster.distinct(), fallback, !client.readOnly && !catalog.readOnly() && !raw.readOnly(),
            unattended = settings?.has("default_assignee") == true && settings.str("default_assignee").isBlank())
    }

    /** Hermes projects a card can work in. An older gateway has none to offer. */
    suspend fun projects(): List<Pair<String, String>> =
        optionalRead { client.request("$KANBAN/projects").rows("projects").map { it.id to it.str("name") } }
            .orEmpty().filter { (id, name) -> id.isNotBlank() && name.isNotBlank() }

    suspend fun detail(board: String, id: String): JSONObject {
        val answer = client.request(boardPath("tasks/${segment(id)}", board))
        require(answer.optJSONObject("task")?.id == id) { "This card is no longer on the selected board." }
        return answer
    }

    suspend fun create(board: String, form: CardForm): CardReceipt {
        require(!client.readOnly) { "This gateway is read-only." }
        require(form.validate() == null) { form.validate().orEmpty() }
        val reply = client.request(boardPath("tasks", board), "POST", form.createBody())
        var task = reply.optJSONObject("task")?.takeIf { it.id.isNotBlank() }
        val warnings = mutableListOf<String>()
        reply.str("warning").orNull()?.let { warnings += masked(it) }
        if (form.reviewer.isNotBlank()) {
            val parent = task?.id
            val review = try {
                parent?.let { client.request(boardPath("tasks", board), "POST", form.reviewBody(it)).optJSONObject("task") }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
            if (review?.id.isNullOrBlank()) warnings += "HQ couldn’t confirm the review card. Check the board before adding one."
        }
        // A missing receipt or failed second step can never lead to another POST.
        if (form.start == "blocked" && task?.status == "triage") {
            val made = task
            task = try {
                val saved = client.request(boardPath("tasks/${segment(made.id)}", board), "PATCH", obj("status" to "blocked"))
                saved.optJSONObject("task")?.takeIf { it.id == made.id }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                null
            }
        }
        if (task?.status != form.start) {
            warnings += "HQ accepted the card but didn’t confirm ${form.start.human()}. Check the board before continuing."
        }
        // "Queue task" authorizes a single dispatcher nudge for a confirmed ready
        // card on this board. Failure here never changes the accepted creation into a retry.
        if (form.start == "ready" && task?.status == "ready") {
            if (task.title != form.title.trim() || task.str("assignee") != form.assignee) {
                warnings += "The returned task details differ. Check the board before starting work."
            } else try {
                client.request(boardPath("dispatch", board), "POST", obj())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                warnings += "The task is queued. HQ couldn’t confirm the dispatcher received the update."
            }
        }
        return CardReceipt(task, warnings.joinToString(" ").orNull())
    }

    private suspend fun checkCurrent(board: String, base: JSONObject): JSONObject {
        val fresh = detail(board, base.id)
        val task = fresh.getJSONObject("task")
        if (client.readOnly || fresh.readOnly() || task.readOnly() || !cardUnchanged(base, task)) throw WorkConflict(
            "This card changed. Refresh to review the current details.", task)
        return fresh
    }

    private suspend fun writeCard(board: String, id: String, updates: JSONObject): JSONObject {
        val reply = client.request(boardPath("tasks/${segment(id)}", board), "PATCH", updates)
        val saved = reply.optJSONObject("task")
        if (saved == null || saved.id != id || updates.namesList().any { key ->
                if (key == "body") saved.str(key) != updates.str(key) else !sameValue(saved.opt(key), updates.opt(key))
            }) unconfirmed("the card change")
        return saved
    }

    suspend fun undo(board: String, saved: JSONObject) {
        val fresh = detail(board, saved.id)
        if (!canUndoCard(saved, fresh) || fresh.readOnly()) throw WorkConflict("The card changed. It’s still on the board.")
        writeCard(board, saved.id, obj("status" to "archived"))
    }

    suspend fun patch(board: String, base: JSONObject, fields: JSONObject) {
        require(fields.length() > 0 && fields.namesList().all { it in setOf("title", "body", "priority", "status") })
        require(!fields.has("status") || fields.status in manualLanes) { "This lane is managed by Hermes." }
        checkCurrent(board, base)
        writeCard(board, base.id, fields)
    }

    suspend fun action(board: String, base: JSONObject, action: String, value: String = ""): JSONObject {
        val body = when (action) {
            "comments" -> {
                require(value.isNotBlank()) { "Enter a comment." }
                obj("author" to "desktop", "body" to value.trim())
            }
            "reassign" -> obj("profile" to value, "reclaim_first" to true)
            "reclaim" -> {
                require(base.status == "running") { "Only a running task can be reclaimed." }
                obj()
            }
            "estimate" -> obj()
            else -> error("Choose a card action.")
        }
        checkCurrent(board, base)
        val answer = client.request(boardPath("tasks/${segment(base.id)}/$action", board), "POST", body)
        if (answer.has("task_id") && answer.str("task_id") != base.id) unconfirmed("the card change")
        return answer
    }

    suspend fun restartAfterFeedback(board: String, before: JSONObject, text: String) {
        val id = before.getJSONObject("task").id
        val current = detail(board, id)
        val ready = restartTarget(before, current, text)
            ?: throw WorkConflict("The worker or comments changed. Check the card before restarting it.")
        action(board, ready, "reclaim")
    }

    suspend fun log(board: String, id: String): String {
        val answer = client.request(boardPath("tasks/${segment(id)}/log?tail=16384", board))
        require(!answer.has("task_id") || answer.str("task_id") == id) { "This log belongs to another card." }
        return if (answer.optBoolean("exists")) masked(answer.str("content").takeLast(16384)).ifBlank { "The log is empty." }
            else "No worker log yet."
    }

    suspend fun remove(board: String, task: JSONObject) {
        checkCurrent(board, task)
        val reply = client.request(boardPath("tasks/${segment(task.id)}", board), "DELETE")
        if (reply.has("task_id") && reply.str("task_id") != task.id) unconfirmed("the deletion")
    }

    suspend fun manageBoard(board: JSONObject, newName: String?): List<JSONObject> {
        require(!client.readOnly) { "This gateway is read-only." }
        val slug = board.str("slug")
        require(newName != null || slug != "default") { "The default board can’t be removed." }
        val catalog = client.request("$KANBAN/boards")
        require(!catalog.readOnly()) { "This gateway is read-only." }
        val latest = catalog.rows("boards").singleOrNull { it.str("slug") == slug }
        if (!sameValue(board, latest)) throw WorkConflict("The board changed. Refresh before continuing.")
        if (newName == null) client.request("$KANBAN/boards/${segment(slug)}", "DELETE")
        else {
            require(newName.isNotBlank() && newName.trim().length <= 90 && newName.none(Char::isISOControl)) { "Enter a board name of up to 90 characters." }
            client.request("$KANBAN/boards/${segment(slug)}", "PATCH", obj("name" to newName.trim()))
        }
        val readback = client.request("$KANBAN/boards")
        if (readback.optJSONArray("boards") == null) unconfirmed("the board change")
        val current = readback.rows("boards").filter { it.str("slug").isNotBlank() }
        val matches = current.filter { it.str("slug") == slug }
        if (newName == null && (matches.isNotEmpty() || current.isEmpty()) ||
            newName != null && matches.singleOrNull()?.str("name") != newName.trim()) unconfirmed("the board change")
        return current
    }

    suspend fun attach(board: String, base: JSONObject, file: WorkFile) {
        require(file.bytes.size in 1..25 * 1024 * 1024) { "Choose a nonempty file up to 25 MB." }
        checkCurrent(board, base)
        val reply = client.upload(boardPath("tasks/${segment(base.id)}/attachments", board), file)
        if (reply.optJSONObject("attachment")?.id.isNullOrBlank()) unconfirmed("the attachment")
    }

    suspend fun attachment(board: String, base: JSONObject, item: JSONObject, remove: Boolean): ByteArray? {
        val current = detail(board, base.id)
        require(current.rows("attachments").any { it.id == item.id && it.str("filename") == item.str("filename") }) {
            "The attachment changed. Refresh this card."
        }
        val path = boardPath("attachments/${segment(item.id)}", board)
        if (!remove) return client.download(path)
        check(!current.readOnly()) { "This board is read-only." }
        client.request(path, "DELETE")
        return null
    }
}
