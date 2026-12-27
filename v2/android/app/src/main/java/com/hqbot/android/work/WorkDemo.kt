package com.hqbot.android.work

import com.hqbot.android.HqApi
import java.net.URLDecoder
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import org.json.JSONObject

/**
 * A separate, in-memory gateway for the fictional studio. It has no reference
 * to the live client. Keeping the account's data here lets Jobs and Inbox, or
 * Tasks and Goals, see one another's edits after a destination switch.
 */
internal class WorkDemo private constructor(
    override val accountId: String, override val profile: String, private val data: Studio
) : HqApi {
    override val demo = true
    override val profiles = (listOf(profile, "default", "ivy", "herald") + data.profiles).filter(::validOwner).distinct()

    companion object {
        private val studios = mutableMapOf<String, Studio>()
        @Synchronized fun discard(account: String) { studios.remove(account) }
        @Synchronized fun forAccount(account: String, profile: String) =
            WorkDemo(account, profile, studios.getOrPut(account) { Studio(profile.takeIf(::validOwner) ?: "default") })
    }

    fun suggest(session: String, command: String): List<com.hqbot.android.offers.ReplyOffer> = synchronized(data) {
        val scope = com.hqbot.android.offers.OfferScope.forChat(this, session)
        val result = data.suggest(profile, session, command)
        com.hqbot.android.offers.OfferParser(scope).history(result)
    }

    override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
        synchronized(data) { data.request(path, method, body?.copyJson() ?: obj(), profile).copyJson() }

    override suspend fun rpc(method: String, params: JSONObject): JSONObject =
        synchronized(data) { data.rpc(method, params).copyJson() }

    override suspend fun download(path: String, profile: String): ByteArray =
        synchronized(data) { data.download(path) }

    override suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String): JSONObject =
        synchronized(data) { data.upload(path, name, bytes).copyJson() }
}

private fun String.queryValue(name: String): String = URLDecoder.decode(
    substringAfter('?', "").split('&').firstOrNull { it.substringBefore('=') == name }?.substringAfter('=').orEmpty(), "UTF-8"
)

private class Studio(private val home: String) {
    private var next = 20
    private var revision = 10
    private val today = LocalDate.now()
    private val now = Instant.now()
    private val yesterday = now.minus(1, ChronoUnit.DAYS)
    private val partner = if (home == "ivy") "herald" else "ivy"
    val profiles = listOf(home, partner, "default", "herald").distinct()
    private fun key(prefix: String) = "$prefix-${next++}"
    private fun stamp() = Instant.now().toString()
    private fun idOf(path: String) = URLDecoder.decode(path.substringBefore('/'), "UTF-8")
    private var settings = obj("enabled" to true, "goals" to true, "capture" to "ask", "ideas" to true,
        "ideas_bot" to home, "ideas_at" to "07:30", "ideas_max" to 3, "quiet_start" to "22:00", "quiet_end" to "08:00",
        "prep_per_day" to 6, "prep_every_hours" to 3, "sort" to "smart")
    private var sections = listOf(
        obj("id" to "studio", "name" to "Studio move", "color" to "teal", "today" to true),
        obj("id" to "launch", "name" to "Open house", "color" to "orange", "today" to true)
    )
    private val tasks = linkedMapOf<String, JSONObject>()
    private val goals = linkedMapOf<String, JSONObject>()
    private val ideas = linkedMapOf("prints" to obj("id" to "prints", "title" to "Print a small visitor map",
        "why" to "The studio has two entrances.", "help" to "I can label the visitor entrance.",
        "source" to "Studio notes", "state" to "new", "who" to "together", "bot" to partner))
    private val offers = linkedMapOf("tour" to obj("id" to "tour", "kind" to "list", "state" to "new",
        "title" to "Studio tours", "list" to "Studio tours", "bot" to partner, "why" to "Keep the walk-through ready.",
        "tasks" to array(listOf(obj("title" to "Confirm tour times"), obj("title" to "Reserve a welcome desk")))))
    private val boards = linkedMapOf("default" to "Studio", "gallery" to "Gallery opening")
    private val cards = mutableMapOf<String, LinkedHashMap<String, JSONObject>>()
    private val files = mutableMapOf<String, ByteArray>()
    private val jobs = mutableMapOf<String, LinkedHashMap<String, JSONObject>>()
    private val runs = mutableMapOf<Pair<String, String>, MutableList<JSONObject>>()
    private val deliveries = mutableMapOf<String, MutableList<JSONObject>>()
    private val answers = mutableMapOf<Pair<String, String>, String>()
    private val blueprint = obj("key" to "brief", "title" to "Morning briefing", "description" to "A short weekday briefing at 9 AM.",
        "fields" to array(listOf(obj("name" to "topic", "label" to "Topic", "default" to "Studio schedule"),
            obj("name" to "deliver", "label" to "Deliver to", "type" to "enum", "default" to "local",
                "strict" to true, "options" to array(listOf("local", "inbox"))))))

    init {
        goals["move"] = obj("id" to "move", "title" to "Open the new studio", "rev" to 3, "status" to "active",
            "why" to "Make space for small classes and weekend workshops.", "due" to today.plusDays(18).toString(),
            "created_at" to now.minus(24, ChronoUnit.DAYS).toString(), "color" to "teal", "lead" to partner,
            "helpers" to array(listOf(home)), "adds" to "ask", "review" to obj("day" to 0, "time" to "08:00"),
            "stands" to obj("by" to partner, "text" to "The layout is ready.", "next" to "Choose a finish before Friday."),
            "milestones" to array(listOf(obj("id" to "plan", "title" to "Approve the floor plan", "done" to true),
                obj("id" to "fit", "title" to "Finish the workshop", "done" to false, "due" to today.plusDays(8).toString()))))
        goals["guests"] = obj("id" to "guests", "title" to "Welcome 50 neighbors", "rev" to 1, "status" to "active",
            "why" to "Fill the seats at our opening weekend.", "due" to today.plusDays(12).toString(),
            "created_at" to now.minus(10, ChronoUnit.DAYS).toString(), "color" to "orange",
            "measure" to obj("unit" to "guests", "start" to 0, "target" to 50, "now" to 32))
        fun task(id: String, title: String, day: LocalDate?, extra: JSONObject = obj()) {
            tasks[id] = obj("id" to id, "title" to title, "rev" to 1, "status" to "open", "who" to "me",
                "section" to "studio", "created_at" to yesterday.toString(), "due" to day?.toString(), "chat" to JSONObject.NULL,
                "log" to array(listOf(obj("by" to "you", "text" to "Added", "at" to yesterday.toString())))).withChanges(extra)
        }
        task("pickup", "Pick up the frame samples", today.minusDays(1), obj("priority" to 2, "tags" to array(listOf("errands"))))
        task("brass", "Choose a finish for the lamps", today, obj("who" to "together", "bot" to partner,
            "goal" to "move", "milestone" to "fit", "priority" to 1, "status" to "needs_you",
            "chat" to obj("profile" to partner, "session_id" to "sample-lamps"),
            "status_note" to "Would you like brushed or polished brass?", "choices" to array(listOf("Brushed", "Polished")),
            "page" to obj("summary" to "Brushed brass hides fingerprints.", "next" to "Order two sample fittings."),
            "made" to array(listOf(obj("kind" to "note", "title" to "Sample notes", "id" to "note", "by" to partner,
                "ref" to "Both samples work with the warm bulbs."),
                obj("kind" to "file", "id" to "samples", "title" to "Finish comparison", "by" to partner,
                    "ref" to "/studio/Lighting/Finishes.md")))))
        files["samples"] = ("# Finish comparison\n\nBrushed brass hides fingerprints and softens reflections." +
            "\n\nPolished brass reflects more light from the display cases.").toByteArray()
        task("sign", "Review the new entrance sign", today, obj("goal" to "move", "milestone" to "fit",
            "due" to dueWire(today, LocalTime.of(15, 0)), "alert" to 30,
            "steps" to array(listOf(PlanStep("scale", "Check scale", done = true).wire(), PlanStep("type", "Check lettering").wire()))))
        task("print", "Order invitations", today.plusDays(1), obj("section" to "launch", "goal" to "guests"))
        task("water", "Water the plants", today.plusDays(3), obj("repeat" to "weekly"))
        task("tape", "Find paper tape", null, obj("section" to null))
        task("desk", "Measure the welcome desk", null, obj("section" to "launch"))
        task("quotes", "Compare courier quotes", null, obj("who" to "bot", "bot" to home, "status" to "working"))
        task("layout", "Share the new floor plan", today, obj("status" to "done", "done_at" to now.toString(),
            "goal" to "move", "milestone" to "plan"))

        fun card(id: String, title: String, status: String, who: String?, body: String, board: String = "default"): JSONObject {
            val task = obj("id" to id, "title" to title, "body" to body, "status" to status, "assignee" to who,
                "priority" to 2, "created_at" to yesterday.epochSecond, "comment_count" to 0)
            return makeDetail(board, task)
        }
        val wait = card("lighting", "Confirm lighting plan", "blocked", partner, "Which bulbs should we use over the workbench?")
        wait.getJSONObject("task").put("block_kind", "needs_input").put("priority", 3).put("comment_count", 1)
        wait.getJSONArray("comments").put(obj("id" to 1, "author" to partner, "body" to "The warm bulbs are in stock.",
            "created_at" to now.epochSecond))
        wait.getJSONArray("attachments").put(obj("id" to "list", "filename" to "Lighting.txt", "size" to 24))
        files["list"] = "Six warm bulbs, 2700 K.".toByteArray()
        card("ideas", "Sketch a welcome table", "triage", null, "Keep the entrance clear.")
        card("moving", "Plan delivery slots", "todo", home, "Check access before delivery.")
        card("labels", "Draft labels", "ready", partner, "Include the new room numbers.")
        card("budget", "Compare paint quotes", "running", home, "Compare the three sample colors.")
            .getJSONObject("task").put("started_at", now.minusSeconds(420).epochSecond)
                .put("last_heartbeat_at", now.minusSeconds(30).epochSecond)
        val done = card("chairs", "Count workshop seats", "done", partner, "Include the folding stools.")
        done.getJSONObject("task").put("result", "18 seats and 4 stools.").put("completed_at", now.epochSecond)
        done.getJSONArray("runs").put(obj("id" to 1, "profile" to partner, "outcome" to "completed", "summary" to "22 seats total."))
        card("artist", "Select a visiting artist", "blocked", null, "Review the shortlist.", "gallery")

        val zone = ZoneId.systemDefault()
        fun nextAt(hour: Int, minute: Int, weekdays: IntRange = 1..7): String {
            val at = (0L..7L).map { today.plusDays(it).atTime(hour, minute).atZone(zone) }
                .first { it.dayOfWeek.value in weekdays && it.toInstant() > now }
            return at.toOffsetDateTime().toString()
        }

        val brief = addJob(home, obj("name" to "Morning studio brief", "prompt" to "Summarize today’s visits and open tasks.",
            "deliver" to "inbox", "schedule" to "0 8 * * 1-5", "next_run_at" to nextAt(8, 0, 1..5)))
        deliver(brief, "Two visits are scheduled for this afternoon. The new sign is ready for review.", now.minusSeconds(1800))
        deliver(brief, "The floor plan is approved. Order sample fittings this week.", yesterday, false)
        addJob(home, obj("name" to "Friday inventory", "prompt" to "List workshop supplies that need replacing.",
            "schedule" to "0 16 * * 5")).put("state", "paused").put("enabled", false)
        addJob(home, obj("name" to "Check visitor calendar", "prompt" to "Check the visitor calendar for new reservations.",
            "schedule" to "0 9 * * *", "next_run_at" to nextAt(9, 0))).put("last_status", "error").put("last_error", "Calendar is disconnected.")
        addJob(partner, obj("name" to "Weekly inspiration", "prompt" to "Find ideas for the welcome table.",
            "schedule" to "30 10 * * 1", "next_run_at" to nextAt(10, 30, 1..1), "deliver" to "local"))
        addJob(home, obj("name" to "Exhibition watch", "prompt" to "Check the studio checklist for changes.",
            "schedule" to "every 30m", "state" to "running", "started_at" to now.minusSeconds(480).toString()))
        addJob(partner, obj("name" to "Delivery board", "prompt" to "Review new delivery slots.",
            "schedule" to "every 15m", "next_run_at" to now.plusSeconds(419).toString()))
    }

    private fun makeDetail(board: String, task: JSONObject): JSONObject {
        val detail = obj("task" to task, "comments" to array(emptyList<Any>()), "runs" to array(emptyList<Any>()),
            "attachments" to array(emptyList<Any>()), "links" to obj(), "link_tasks" to array(emptyList<Any>()),
            "events" to array(listOf(obj("id" to key("e"), "kind" to "created", "created_at" to task.opt("created_at"),
                "payload" to obj("status" to task.status)))))
        cards.getOrPut(board) { linkedMapOf() }[task.id] = detail
        return detail
    }

    private fun addJob(owner: String, fields: JSONObject): JSONObject {
        val job = obj("profile" to owner, "id" to key("job"), "enabled" to true, "state" to "scheduled",
            "created_at" to stamp(), "deliver" to "local", "supports_fallback_providers" to true,
            "name" to fields.str("prompt").take(50)).withChanges(fields)
        jobs.getOrPut(owner) { linkedMapOf() }[job.id] = job
        return job
    }

    private fun deliver(job: JSONObject, result: String, at: Instant, unread: Boolean = true) {
        val session = key("session")
        val run = obj("id" to session, "profile" to job.owner, "source" to "cron", "title" to job.jobName,
            "started_at" to at.epochSecond, "preview" to result.take(90))
        runs.getOrPut(job.owner to job.id) { mutableListOf() }.add(0, run)
        answers[job.owner to session] = result
        if (job.str("deliver").commaList().contains("inbox")) {
            deliveries.getOrPut(job.owner) { mutableListOf() }.add(0, obj("session_id" to session, "job_id" to job.id,
                "job_name" to job.jobName, "preview" to result.take(90), "delivered_at" to at.epochSecond,
                "unread" to unread, "running" to false))
        }
        if ((parseMoment(job.str("last_run_at")) ?: Instant.EPOCH) <= at) {
            job.put("last_run_at", at.toString()).put("last_status", "ok").remove("last_error")
        }
    }


    fun request(path: String, method: String, body: JSONObject, owner: String): JSONObject {
        val route = path.substringBefore('?')
        return when {
            route.startsWith(TASKS) || route.startsWith(GOALS) -> plan(route, method, body)
            route.startsWith(KANBAN) -> board(route.removePrefix("$KANBAN/"), path.queryValue("board"), method, body)
            route.startsWith(CRON) -> scheduler(route, method, body, owner)
            route.startsWith("/api/sessions/") -> {
                val id = idOf(route.removePrefix("/api/sessions/"))
                val answer = answers[owner to id] ?: error("This demo result is no longer available.")
                obj("session_id" to id, "profile" to owner, "messages" to array(listOf(obj("role" to "assistant", "content" to answer))))
            }
            else -> error("This action isn’t available in the demo.")
        }
    }

    fun suggest(bot: String, session: String, command: String): org.json.JSONArray {
        val id = key("chat")
        val call = key("tool")
        val name: String
        val args: JSONObject
        val result: JSONObject
        when (command) {
            "/done" -> {
                name = "tasks_update"
                val reason = "The designer has approved the final lettering."
                args = obj("id" to id, "offer_done" to reason)
                result = obj("id" to id, "rev" to 1, "title" to "Review the entrance sign", "status" to "open",
                    "section" to "studio", "who" to "me",
                    "offer" to obj("kind" to "done", "by" to bot, "text" to reason))
                tasks[id] = result.copyJson()
            }
            "/plan" -> {
                name = "goals_offer"
                val goal = key("goal")
                val title = "Host a neighborhood workshop"
                val stage = "Finish the workshop"
                args = obj("kind" to "plan", "goal" to goal)
                goals[goal] = obj("id" to goal, "rev" to 1, "title" to title, "lead" to bot,
                    "status" to "active", "milestones" to org.json.JSONArray())
                offers[id] = obj("id" to id, "kind" to "plan", "state" to "new", "bot" to bot,
                    "session_id" to session, "goal" to goal, "title" to title,
                    "built_on" to array(listOf("A weekend workshop for eight people")),
                    "setup" to obj("why" to "Make space for small classes."),
                    "milestones" to array(listOf(obj("title" to stage))),
                    "tasks" to array(listOf(obj("title" to "Order the workshop stools", "who" to "me", "milestone" to stage),
                        obj("title" to "Draft the workshop checklist", "who" to "bot", "bot" to bot))))
                result = obj("offer" to "waiting", "id" to id, "kind" to "plan")
            }
            else -> {
                name = "tasks_offer"
                val title = "Gallery walk"
                args = obj("list" to title)
                val proposal = obj("id" to id, "state" to "new", "bot" to bot, "session_id" to session,
                    "list" to title, "new" to true, "why" to "Give the visitors a smooth arrival.",
                    "tasks" to array(listOf(obj("title" to "Confirm the gallery hours"), obj("title" to "Reserve a welcome desk"))))
                offers[id] = proposal
                result = obj("offer" to proposal.copyJson())
            }
        }
        revision++
        return array(listOf(
            obj("role" to "assistant", "tool_calls" to array(listOf(obj("id" to call, "type" to "function",
                "function" to obj("name" to name, "arguments" to args.toString()))))),
            obj("role" to "tool", "tool_call_id" to call, "tool_name" to name, "content" to result.toString())))
    }

    private fun answerChat(proposal: JSONObject, body: JSONObject): JSONObject {
        val action = body.str("action")
        val goal = goals[proposal.str("goal")]
        require(proposal.str("state") == if (action == "undo") "accepted" else "new")
        when (action) {
            "decline" -> proposal.put("state", "declined")
            "accept" -> {
                val listed = goal == null && body.optBoolean("list")
                val section = if (listed) key("list") else ""
                val mid = if (goal == null) "" else key("stage")
                if (goal != null) {
                    require(body.optBoolean("plan") && body.optBoolean("in_goal"))
                    val milestone = proposal.rows("milestones").single().copyJson().put("id", mid)
                    goal.put("milestones", array(listOf(milestone))).put("rev", goal.rev + 1)
                        .put("why", proposal.getJSONObject("setup").getString("why"))
                    proposal.put("made_milestones", array(listOf(mid))).put("in_goal", true)
                } else {
                    proposal.put("listed", listed)
                    if (listed) sections += obj("id" to section, "name" to proposal.str("list"), "bot" to proposal.str("bot"))
                }
                val made = proposal.rows("tasks").map { source ->
                    val id = key("task")
                    val task = source.copyJson().put("id", id).put("rev", 1).put("status", "open")
                    if (!task.has("who")) task.put("who", "me")
                    if (listed) task.put("section", section)
                    if (goal != null) task.put("goal", goal.id)
                    if (task.has("milestone")) task.put("milestone", mid)
                    tasks[id] = task
                    id
                }
                proposal.put("state", "accepted").put("added", array(made))
            }
            "undo" -> {
                val added = proposal.strings("added")
                require(added.all { tasks[it]?.rev == 1L })
                val section = tasks[added.firstOrNull()]?.str("section").orEmpty()
                require(section.isBlank() || tasks.values.none { it.str("section") == section && it.id !in added })
                if (goal != null) {
                    require(goal.rev == 2L && tasks.values.none { it.str("goal") == goal.id && it.id !in added })
                    goal.put("milestones", org.json.JSONArray()).put("rev", goal.rev + 1)
                    goal.remove("why")
                    proposal.remove("made_milestones")
                }
                added.forEach(tasks::remove)
                if (section.isNotBlank()) sections = sections.filterNot { it.id == section }
                proposal.put("state", "undone").put("added", org.json.JSONArray())
            }
            else -> error("This decision isn’t available in the sample.")
        }
        return obj("rev" to revision, "offer" to proposal, "sections" to array(sections), "goals" to array(goals.values))
    }

    private fun plan(route: String, method: String, body: JSONObject): JSONObject {
        val goal = route.startsWith(GOALS)
        val tail = route.removePrefix(if (goal) GOALS else TASKS).trimStart('/')
        val id = idOf(tail)
        val rows = if (goal) goals else tasks
        if (method == "GET") return when (tail) {
            "" -> obj("tasks" to array(tasks.values), "goals" to array(goals.values), "goal_bots" to true,
                "rev" to revision, "settings" to settings, "sections" to array(sections), "lists" to true,
                "fields" to true, "files" to true, "offers" to array(offers.values),
                "ideas" to ideas.values.count { it.str("state") == "new" })
            "settings" -> settings
            "ideas" -> obj("on" to settings.optBoolean("ideas"), "bot" to home,
                "ideas" to array(ideas.values.filter { it.str("state") == "new" }))
            else -> error("This item isn’t in the demo.")
        }
        revision++
        when (id) {
            "prep-job" -> return obj("ok" to true)
            "settings" -> {
                settings = settings.withChanges(body)
                return settings
            }
            "sections" -> {
                sections = body.rows("sections").map { if (it.id.isBlank()) it.put("id", key("list")) else it }
                for (t in tasks.values) if (sections.none { it.id == t.str("section") } && t.str("section").isNotEmpty()) {
                    t.put("section", JSONObject.NULL).put("rev", t.rev + 1)
                }
                return obj("sections" to array(sections))
            }
            "ideas" -> {
                val idea = ideas[idOf(tail.removePrefix("ideas/"))] ?: error("Suggestion unavailable.")
                val action = tail.substringAfterLast('/')
                idea.put("state", when (action) { "add" -> "added"
                    "restore" -> "new"
                    else -> "dismissed" })
                val reply = obj("idea" to idea)
                if (action == "add") {
                    val start = body.optBoolean("start")
                    val made = plan(TASKS, "POST", obj("title" to idea.title, "notes" to idea.str("why"),
                        "who" to idea.str("who"), "bot" to idea.str("bot"), "prep" to start))
                    idea.put("task_id", made.id)
                    reply.put("task", made)
                    if (start) reply.put("start", "started: demo")
                }
                return reply
            }
            "offers" -> {
                val proposal = offers[idOf(tail.removePrefix("offers/"))] ?: error("Proposal unavailable.")
                if (proposal.id.startsWith("chat-")) return answerChat(proposal, body)
                when (body.str("action")) {
                    "accept" -> {
                        val section = if (body.optBoolean("list")) key("list") else ""
                        if (section.isNotEmpty()) sections += obj("id" to section, "name" to proposal.title)
                        val made = proposal.rows("tasks").map { plan(TASKS, "POST", obj("title" to it.title, "section" to section.orNull())).id }
                        proposal.put("state", "accepted").put("added", array(made)).put("section", section)
                    }
                    "undo" -> {
                        val added = proposal.strings("added")
                        require(added.all { tasks[it]?.rev == 1L }) { "An added task changed. The proposal is still saved." }
                        val section = proposal.str("section")
                        require(section.isBlank() || tasks.values.none { it.str("section") == section && it.id !in added }) {
                            "New tasks were added to this list. It’s still saved."
                        }
                        added.forEach { tasks.remove(it) }
                        sections = sections.filterNot { it.id == section }
                        proposal.put("state", "new")
                    }
                    else -> proposal.put("state", "declined")
                }
                return obj("offer" to proposal)
            }
        }
        if (tail.isEmpty() && method == "POST") {
            val made = obj("id" to key(if (goal) "goal" else "task"), "rev" to 1, "created_at" to stamp(),
                "status" to if (goal) "active" else "open", "who" to "me",
                "log" to array(listOf(obj("at" to stamp(), "by" to "you", "text" to "Added")))).withChanges(body)
            made.rows("milestones").forEach { it.put("id", key("milestone")) }
            rows[made.id] = made
            return made
        }
        val base = rows[id] ?: error("This item was removed.")
        if (method == "DELETE" && !tail.contains('/')) {
            rows.remove(id)
            if (goal) for (t in tasks.values.filter { it.str("goal") == id }) {
                t.put("goal", JSONObject.NULL).put("milestone", JSONObject.NULL).put("rev", t.rev + 1)
            }
            return obj("ok" to true)
        }
        val updated = when {
            tail.endsWith("/attach") -> {
                val mid = key("attachment")
                val file = body.str("kind") == "file"
                if (file) files[mid] = java.util.Base64.getDecoder().decode(body.str("data"))
                val item = obj("id" to mid, "kind" to body.str("kind"), "by" to "you",
                    "title" to if (file) body.str("name") else body.title.orNull() ?: body.str("url"),
                    "ref" to if (file) "/demo/task-files/$id/${body.str("name")}" else body.str("url"))
                base.copyJson().put("made", array(base.rows("made") + item))
            }
            tail.contains("/made/") -> {
                val mid = tail.substringAfterLast('/')
                files.remove(mid)
                base.copyJson().put("made", array(base.rows("made").filterNot { it.id == mid }))
            }
            method == "PATCH" -> {
                if (base.rev != body.rev) throw WorkConflict("This item changed.", base)
                base.withChanges(body)
            }
            else -> error("This change isn’t available in the demo.")
        }
        val assigned = if (goal) "lead" else "bot"
        if (!body.has("chat") && updated.str(assigned) != base.str(assigned)) updated.put("chat", JSONObject.NULL)
        if (body.has("status")) updated.put("done_at", if (body.status == "done") stamp() else JSONObject.NULL)
        if (body.optBoolean("keep_open")) updated.optJSONObject("offer")?.put("kept", true)
        if (body.has("status") && id.startsWith("chat-")) updated.remove("offer")
        if (body.has("measure_now")) {
            val m = updated.getJSONObject("measure")
            m.put("now", body.opt("measure_now"))
            m.put("history", array(m.rows("history") + obj("at" to stamp(), "value" to m.opt("now"))))
        }
        if (body.has("milestones")) {
            val keep = updated.rows("milestones").map { if (it.id.isBlank()) it.put("id", key("milestone")); it.id }
            for (t in tasks.values.filter { it.str("goal") == id && it.str("milestone").isNotBlank() && it.str("milestone") !in keep }) {
                t.put("milestone", JSONObject.NULL).put("rev", t.rev + 1)
            }
        }
        updated.put("rev", base.rev + 1).put("updated_at", stamp()).put("log", array(base.rows("log") +
            obj("by" to "you", "at" to stamp(), "text" to (if (body.has("status")) body.status.human() else "Updated"))))
        rows[id] = updated
        return updated
    }

    private fun board(tail: String, slug: String, method: String, body: JSONObject): JSONObject {
        when (tail) {
            "dispatch" -> return obj("ok" to true)
            "boards" -> if (method == "POST") {
                val id = body.str("slug")
                require(id !in boards)
                boards[id] = body.str("name")
                return obj("slug" to id, "name" to boards.getValue(id))
            } else return obj("current" to "default", "boards" to array(boards.map { (id, name) ->
                obj("slug" to id, "name" to name, "total" to cards[id].orEmpty().values.count {
                    it.getJSONObject("task").status != "archived"
                })
            }))
            "profiles" -> return obj("profiles" to array(profiles.map { obj("name" to it) }))
            "orchestration" -> return obj("resolved_default_assignee" to home)
        }
        if (tail.startsWith("boards/")) {
            val id = tail.substringAfter('/')
            if (method == "DELETE") {
                require(id != "default")
                boards.remove(id)
            } else boards[id] = body.str("name")
            return obj("ok" to true)
        }
        check(boards.containsKey(slug)) { "That board is no longer available." }
        val records = cards.getOrPut(slug) { linkedMapOf() }
        if (tail == "board") return obj("columns" to array(laneOrder.map { lane ->
            obj("name" to lane, "tasks" to array(records.values.map { it.getJSONObject("task") }.filter { it.status == lane }))
        }))
        if (tail == "tasks" && method == "POST") {
            val task = body.copyJson().put("id", key("card")).put("created_at", Instant.now().epochSecond)
                .put("status", if (body.optBoolean("triage")) "triage" else "ready").put("comment_count", 0)
            return makeDetail(slug, task)
        }
        if (tail.startsWith("attachments/")) {
            val id = tail.substringAfter('/')
            records.values.forEach { it.put("attachments", array(it.rows("attachments").filterNot { item -> item.id == id })) }
            files.remove(id)
            return obj("ok" to true)
        }
        val id = idOf(tail.removePrefix("tasks/"))
        val detail = records[id] ?: error("The card isn’t here.")
        val task = detail.getJSONObject("task")
        if (method == "DELETE") {
            records.remove(id)
            return obj("deleted" to true, "task_id" to id)
        }
        val kind = tail.substringAfterLast('/')
        when (kind) {
            "log" -> return obj("exists" to true, "content" to "Loaded the studio brief.\nChecked the sample notes.")
            "estimate" -> return obj("ok" to true, "est_tokens" to 1600, "complexity" to "Small")
            "reassign" -> task.put("assignee", body.str("profile").orNull() ?: JSONObject.NULL)
            "reclaim" -> task.put("status", "ready")
            "comments" -> {
                detail.getJSONArray("comments").put(body.put("id", key("comment")).put("created_at", Instant.now().epochSecond))
                task.put("comment_count", detail.rows("comments").size)
            }
            else -> if (method == "PATCH") body.namesList().forEach { task.put(it, body.opt(it)) } else return detail
        }
        task.put("updated_at", stamp())
        detail.getJSONArray("events").put(obj("id" to key("event"), "kind" to if (kind == id) "edited" else kind,
            "created_at" to Instant.now().epochSecond, "payload" to body))
        return detail
    }

    fun upload(path: String, name: String, bytes: ByteArray): JSONObject {
        val board = path.queryValue("board")
        val id = idOf(path.substringAfter("$KANBAN/tasks/"))
        val detail = cards[board]?.get(id) ?: error("This card was removed.")
        val file = obj("id" to key("file"), "filename" to name, "size" to bytes.size)
        files[file.id] = bytes.copyOf()
        detail.getJSONArray("attachments").put(file)
        return obj("attachment" to file)
    }

    fun download(path: String): ByteArray {
        val id = path.substringBefore('?').substringAfterLast('/')
        return files[id]?.copyOf() ?: error("This file isn’t available in the demo.")
    }


    private fun scheduler(route: String, method: String, body: JSONObject, owner: String): JSONObject {
        val list = jobs.getOrPut(owner) { linkedMapOf() }
        when (route) {
            "$CRON/blueprints" -> return obj("blueprints" to array(listOf(blueprint)))
            "$CRON/delivery-targets" -> return obj("targets" to array(listOf(obj("id" to "local", "name" to "Run history only"),
                obj("id" to "inbox", "name" to "Inbox"), obj("id" to "bot-chat:$owner", "name" to "Bot Chat · $owner"))))
            "$CRON/blueprints/instantiate" -> {
                val values = body.getJSONObject("values")
                return addJob(owner, obj("name" to blueprint.title, "schedule" to "0 9 * * 1-5", "deliver" to values.str("deliver"),
                    "prompt" to "Summarize ${values.str("topic")}."))
            }
            JOBS -> return if (method == "POST") addJob(owner, body) else obj("items" to array(list.values))
        }
        val id = idOf(route.removePrefix("$JOBS/"))
        val job = list[id] ?: error("The demo job was removed.")
        when {
            method == "DELETE" -> {
                list.remove(id)
                return obj("ok" to true)
            }
            route.endsWith("/runs") -> return obj("runs" to array(runs[owner to id].orEmpty()))
            route.endsWith("/trigger") -> deliver(job, "Demo run complete. The studio notes are ready for review.", Instant.now())
            route.endsWith("/pause") -> job.put("state", "paused").put("enabled", false)
            route.endsWith("/resume") -> job.put("state", "scheduled").put("enabled", true)
            method == "PUT" -> {
                val updates = body.getJSONObject("updates")
                if (updates.has("schedule") && updates.str("schedule") != job.jobSchedule) job.remove("next_run_at")
                for (key in updates.namesList()) job.put(key, updates.opt(key))
            }
        }
        return job
    }

    fun rpc(method: String, params: JSONObject): JSONObject {
        val inbox = deliveries.getOrPut(params.str("profile")) { mutableListOf() }
        return when (method) {
            "model.options" -> obj("profile" to params.str("profile"), "providers" to array(listOf(
                obj("slug" to "studio", "name" to "Studio", "models" to array(listOf("paper-2", "paper-mini"))),
                obj("slug" to "ink", "name" to "Ink", "models" to array(listOf("print", "print-fast"))))))
            "inbox.list" -> obj("items" to array(inbox), "unread_count" to inbox.count { it.optBoolean("unread") })
            "inbox.read" -> {
                val row = inbox.single { it.str("session_id") == params.str("session_id") }
                row.put("unread", !params.optBoolean("read"))
                obj("session_id" to row.str("session_id"), "unread" to row.optBoolean("unread"))
            }
            else -> error("This action isn’t available in the demo.")
        }
    }
}
