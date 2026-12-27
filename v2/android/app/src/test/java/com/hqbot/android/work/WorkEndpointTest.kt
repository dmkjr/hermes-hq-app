package com.hqbot.android.work

import com.hqbot.android.HqApi
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

internal data class Call(val path: String, val method: String, val profile: String, val body: JSONObject?)

internal class RecordingApi(
    override var accountId: String = UUID.randomUUID().toString(),
    override var profile: String = "ivy",
    override val demo: Boolean = false
) : HqApi {
    override val profiles = listOf("default", "ivy", "ops")
    val calls = mutableListOf<Call>()
    var respond: (Call) -> JSONObject = { error("Unexpected request to ${it.path}") }

    private fun record(call: Call): JSONObject {
        synchronized(calls) { calls.add(call) }
        check(!demo) { "Demo must not call the parent API." }
        return respond(call).copyJson()
    }

    override suspend fun request(path: String, method: String, body: JSONObject?, profile: String) =
        record(Call(path, method, profile, body?.copyJson()))

    override suspend fun rpc(method: String, params: JSONObject) =
        record(Call(method, "RPC", params.str("profile"), params.copyJson()))

    override suspend fun download(path: String, profile: String): ByteArray =
        record(Call(path, "DOWNLOAD", profile, null)).str("text").toByteArray()

    override suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String) =
        record(Call(path, "UPLOAD", profile, obj("name" to name, "length" to bytes.size)))
}

internal suspend inline fun <reified T : Exception> expectFailure(noinline perform: suspend () -> Unit) {
    val failure = runCatching { perform() }.exceptionOrNull()
    assertTrue("Expected ${T::class.java.simpleName} but received $failure", failure is T)
}

class WorkEndpointTest {
    private val api = RecordingApi()
    private val client = WorkClient(api)
    private val plans = PlanRepository(client)
    private val board = BoardRepository(client)
    private val task = obj("id" to "task one", "rev" to 3, "title" to "New studio", "status" to "open")
    private val card = obj("id" to "k7", "status" to "triage", "title" to "Studio")

    @Test fun allBotScheduleReadUsesOneSnapshotAndFiltersForeignRows() = runBlocking {
        api.respond = { request ->
            assertEquals(Call(JOBS, "GET", "all", null), request)
            obj("jobs" to array(listOf(
                obj("id" to "job1", "profile" to "ivy", "name" to "Compile"),
                obj("id" to "job1", "profile" to "ops", "read_only" to true, "name" to "Deploy"),
                obj("id" to "hidden", "profile" to "unknown"),
                obj("id" to "../invalid", "profile" to "ivy")
            )))
        }
        val jobs = JobRepository(client).list("all")
        assertEquals(listOf("ivy", "ops"), jobs.jobs.map { it.owner })
        assertEquals(setOf("ops"), jobs.readOnly)
        assertEquals(1, api.calls.size)
        expectFailure<IllegalArgumentException> { client.request(JOBS, "POST", obj(), "all") }
        assertEquals(1, api.calls.size)
    }

    @Test fun olderSchedulesFallbackToSeparateScopedReadsWhenTheAggregateHasOneOwner() = runBlocking {
        api.respond = { request ->
            val owner = request.profile.takeUnless { it == "all" } ?: "ivy"
            obj("profile" to owner, "items" to array(listOf(obj("id" to "job1", "profile" to owner))))
        }
        val jobs = JobRepository(client).list("all")
        assertEquals(api.profiles.toSet(), jobs.jobs.map { it.owner }.toSet())
        assertEquals("all", api.calls.first().profile)
        assertEquals(4, api.calls.size)
        assertTrue(api.calls.all { it.method == "GET" && it.path == JOBS })
    }

    @Test fun taskRowUsesTheHelpersWordsAndRetiresTheNoteOnCompletion() {
        val row = obj("status" to "working", "status_note" to "Comparing colors")
        assertEquals("Working on it", row.taskLine(true, false))
        assertEquals("Comparing colors", row.taskLine(true, true))
        assertEquals("Comparing colors", row.put("status", "needs_you").taskLine(true, false))
        assertEquals("Needs you", row.put("status_note", "").taskLine(true, false))
        assertEquals("Finished its part", row.put("status", "ready").taskLine(true, false))
        assertEquals("Not started yet", row.put("status", "open").taskLine(true, false))
        assertEquals("", row.put("status", "done").taskLine(true, false))
    }

    @Test fun jobsUseNaturalReadableTitlesAndKeepRawKeys() {
        val raw = listOf("weekly-list", "gbrain-daily-update-check-local", "GBrain cards", "Weekly check",
            "iphone_qa_report", "ios-ci", "Status: RGB", "batch-10", "batch-2")
        val jobs = raw.mapIndexed { index, title -> obj("id" to index.toString(), "name" to title) }
        val names = JobNames(jobs)
        assertEquals("GBrain daily update check local", names.label(jobs[1]))
        assertEquals("iPhone QA report", names.label(jobs[4]))
        assertEquals("iOS CI", names.label(jobs[5]))
        assertEquals("Status: RGB", names.label(jobs[6]))
        assertEquals(listOf("Batch 2", "Batch 10"), names.sorted.take(2).map(names::label))
        assertEquals("Weekly list", names.label(names.sorted.last()))
        assertEquals(raw, jobs.map { it.jobName })
    }

    @Test fun alertTimingUsesTheSameGracePeriodAsTheDock() {
        val now = java.time.Instant.parse("2026-12-20T21:50:00Z")
        val utc = java.time.ZoneOffset.UTC
        fun at(seconds: Long) = obj("next_run_at" to now.plusSeconds(seconds).toString())
        assertEquals("in 6 min", at(360).runTiming(now, utc))
        assertEquals("Next in 1 minute", at(59).jobEdge(now, utc)?.spoken)
        assertEquals("in 7 min", at(390).runTiming(now, utc))
        assertEquals("Now", at(-900).runTiming(now, utc))
        assertEquals("25h late", at(-90000).runTiming(now, utc))
        assertEquals("2d late", at(-172800).runTiming(now, utc))
        assertEquals("15m late", at(-901).runTiming(now, utc))
        assertEquals("Tomorrow", at(8600).runTiming(now, utc))
        assertEquals("", at(360).put("state", "paused").runTiming(now, utc))
        val run = at(360).put("state", "running").put("started_at", now.minusSeconds(480).toString())
        assertEquals("8m so far", run.runTiming(now, utc))
        assertEquals("Running for 8 minutes", run.jobEdge(now, utc)?.spoken)
        assertNull(run.put("started_at", now.minusSeconds(86400).toString()).jobEdge(now, utc))
        assertEquals("Yesterday", at(360).put("state", "completed")
            .put("last_run_at", now.minusSeconds(86500).toString()).runTiming(now, utc))
        assertEquals("", obj().runTiming(now, utc))
    }

    @Test fun todayUsesTimesInTheDeviceZoneAndHidesOnlyTheImpliedDay() {
        val today = java.time.LocalDate.of(2026, 12, 21)
        val zone = java.time.ZoneId.of("America/Chicago")
        assertEquals("", overviewDate("2026-12-21", today, zone, true))
        assertEquals("Today", overviewDate("2026-12-21", today, zone))
        assertEquals("Tomorrow", overviewDate("2026-12-22", today, zone, true))
        assertEquals(clockLabel(java.time.LocalTime.of(17, 10)), overviewDate("2026-12-21T23:10:00Z", today, zone, true))
        assertTrue(overviewDate("2026-12-21T05:00:00Z", today, zone, true).startsWith("Yesterday"))
    }

    private fun chatTask() = task.copyJson().put("who", "bot").put("bot", "ivy").put("id", "studio")
    private fun chat(item: JSONObject) = PlanConversation.read(api.accountId, PlanKind.TASK, item, api.profiles)
    private fun listWith(item: JSONObject) = obj("tasks" to array(listOf(item)))

    @Test fun chatAttachmentUsesOneReviewedFieldAndTheLatestSharedRevision() = runBlocking {
        val row = chatTask().put("chat", JSONObject.NULL)
        val owner = chat(row)
        val saved = row.copyJson().put("chat", owner.link("room-7")).put("rev", 4)
        api.respond = { call -> when (call.method) {
            "GET" -> listWith(row)
            "PATCH" -> obj("task" to saved)
            else -> error("Unexpected request")
        }}
        assertTrue(plans.attachChat(owner, "room-7"))
        assertEquals(listOf("GET", "PATCH"), api.calls.map { it.method })
        assertTrue(api.calls.all { it.profile == "default" })
        assertTrue(sameValue(obj("rev" to 3, "chat" to owner.link("room-7")), api.calls.last().body))
        api.respond = { listWith(saved) }
        assertTrue(plans.attachChat(owner, "room-7"))
        expectFailure<com.hqbot.android.GatewayError> { plans.attachChat(owner, "room-8") }
        assertEquals(1, api.calls.count { it.method == "PATCH" })
    }

    @Test fun olderGatewayKeepsLocalLinkAndDoesNotGetAnUnknownPatch() = runBlocking {
        val row = chatTask()
        api.respond = { listWith(row) }
        assertFalse(plans.attachChat(chat(row), "room-7"))
        assertEquals(listOf("GET"), api.calls.map { it.method })
    }

    @Test fun aReadOnlyOrReassignedTaskCannotBindOrSend() = runBlocking {
        val row = chatTask().put("chat_known", true)
        val owner = chat(row)
        for (state in listOf(listWith(row).put("read_only", true), listWith(row.copyJson().put("bot", "ops")),
            listWith(row.copyJson().put("rev", 4)), listWith(row.copyJson().put("chat", owner.link("other"))))) {
            api.respond = { state }
            expectFailure<com.hqbot.android.GatewayError> {
                plans.verifyChat(owner, api.profiles, obj(), exact = true, write = true)
            }
            expectFailure<com.hqbot.android.GatewayError> { plans.attachChat(owner, "room-7") }
        }
        assertTrue(api.calls.all { it.method == "GET" })
    }

    @Test fun aTaskResultUsesOnlyTheVerifiedTaskChatAndARegularFile() = runBlocking {
        val item = obj("kind" to "file", "id" to "plan", "title" to "Plan", "by" to "ivy", "ref" to "/studio/One plan.md")
        val row = chatTask().put("made", array(listOf(item))).put("chat", chat(chatTask()).link("lamp-chat"))
        val plan = chat(row)
        api.respond = { call ->
            when {
                call.method == "DOWNLOAD" -> obj("text" to "Hello")
                call.path.startsWith("/api/fs/stat?") -> obj("size" to 5, "path" to item.str("ref"), "profile" to "ivy")
                else -> listWith(row)
            }
        }
        val preview = plans.readResult(client, plan, api.profiles, obj(), item)
        assertEquals("Hello", String(preview.bytes))
        assertEquals("One plan.md", preview.name)
        assertEquals(listOf("default", "ivy", "ivy"), api.calls.map { it.profile })
        assertTrue(api.calls.drop(1).all { it.path.endsWith("&session_id=lamp-chat") })
        val revised = item.copyJson().put("id", "v2").put("title", "  PLAN").put("ref", "/studio/two.md")
        row.getJSONArray("made").put(revised)
        assertEquals("v2", shownResults(row).single().id)
        expectFailure<IllegalArgumentException> { plans.readResult(client, plan, api.profiles, obj(), item) }
        assertEquals(1, api.calls.count { it.method == "DOWNLOAD" })
    }

    @Test fun unsafeAndCrossTaskResultsAreUnavailable() {
        val owner = chat(chatTask())
        val item = obj("kind" to "file", "id" to "photo", "by" to "ivy", "ref" to "/studio/Poster.png")
        for (path in listOf("../Poster.png", "/studio/../Poster.png", "/studio/.env",
            "/data/task-files/other/Poster.png", "https://example.invalid/a", "//studio/share/Poster.png")) {
            assertNull(deliverableFile(owner, item.copyJson().put("ref", path)))
        }
        assertNull(deliverableFile(owner, item.copyJson().put("by", "ops")))
        assertNull(deliverableFile(owner, item.copyJson().put("by", "you")))
        assertNotNull(deliverableFile(owner, item.copyJson().put("by", "you").put("ref", "/data/task-files/studio/file.png")))
    }

    @Test fun sharedPlansUseDefaultScopeAndSendOnlyReviewedFields() = runBlocking {
        api.respond = { call ->
            when (call.method) {
                "POST" -> task
                "PATCH" -> obj("task" to task.copyJson().put("rev", 4).put("status", "done"))
                else -> error("Unexpected request")
            }
        }
        val made = plans.save(PlanKind.TASK, null, obj("title" to task.title, "who" to "bot", "bot" to "ivy")).item
        plans.patch(made, obj("status" to "done"))
        assertEquals(2, api.calls.size)
        assertTrue(api.calls.all { it.profile == "default" })
        assertEquals("/api/plugins/hermes-hq-push/tasks", api.calls.first().path)
        val create = api.calls.first().body!!
        assertFalse(create.getBoolean("prep"))
        assertEquals("app", create.getJSONObject("source").str("kind"))
        assertEquals("/api/plugins/hermes-hq-push/tasks/task%20one", api.calls.last().path)
        assertTrue(sameValue(obj("rev" to 3, "status" to "done"), api.calls.last().body))
    }

    @Test fun stalePatchComparesFreshRevisionWithoutRetrying() = runBlocking {
        api.respond = {
            if (it.method == "PATCH") error("Conflict")
            obj("tasks" to array(listOf(task.copyJson().put("rev", 4).put("title", "Latest"))))
        }
        val failure = runCatching { plans.patch(task, obj("title" to "My draft")) }.exceptionOrNull()
        assertTrue(failure is WorkConflict)
        assertEquals("Latest", (failure as WorkConflict).latest?.title)
        assertEquals(listOf("PATCH", "GET"), api.calls.map { it.method })
        expectFailure<WorkConflict> { plans.remove(PlanKind.TASK, task) }
        assertFalse(api.calls.any { it.method == "DELETE" })
    }

    @Test fun teamIgnoredOnGoalCreateUsesOneRevisionPatchAndReportsPartialSuccess() = runBlocking {
        val created = obj("id" to "g", "rev" to 1, "title" to "Studio", "status" to "active")
        api.respond = {
            when (it.method) {
                "POST" -> created
                "PATCH" -> error("Unavailable")
                else -> obj("tasks" to array(listOf<Any>()), "goals" to array(listOf(created)))
            }
        }
        val receipt = plans.save(PlanKind.GOAL, null, GoalForm("Studio", lead = "ivy", helpers = listOf("ops")).wire(true, true))
        assertNotNull(receipt.warning)
        assertEquals("g", receipt.item.id)
        assertEquals(1, api.calls.count { it.method == "POST" })
        val patch = api.calls.single { it.method == "PATCH" }
        assertEquals("/api/plugins/hermes-hq-push/goals/g", patch.path)
        assertEquals(setOf("rev", "lead", "helpers", "adds", "review"), patch.body!!.namesList().toSet())
        assertTrue(patch.body.isNull("review"))
        assertEquals(1L, patch.body.rev)
    }

    @Test fun wholeListUpdatesKeepUnknownFieldsAndStopOnConcurrentChanges() = runBlocking {
        val list = obj("id" to "studio", "name" to "Studio", "checked_at" to "yesterday", "custom" to "preserve")
        val base = PlanSnapshot(obj("tasks" to array(listOf<Any>()), "rev" to 9, "sections" to array(listOf(list))))
        val next = listOf(list.copyJson().put("name", "Workshop"))
        var latest = base.raw
        api.respond = { if (it.method == "GET") latest else it.body!! }
        plans.saveSections(base, next)
        val put = api.calls.single { it.method == "PUT" }
        assertEquals("$TASKS/sections", put.path)
        val row = put.body!!.rows("sections").single()
        assertFalse(row.has("checked_at"))
        assertEquals("preserve", row.str("custom"))
        latest = base.raw.copyJson().put("rev", 10)
        expectFailure<WorkConflict> { plans.saveSections(base, next) }
        assertEquals(1, api.calls.count { it.method == "PUT" })
    }

    @Test fun settingsMergeUntouchedValuesAndReturnConflictingFieldsForReview() = runBlocking {
        val before = obj("capture" to "ask", "goals" to true, "quiet_start" to "21:00")
        var latest = before.copyJson().put("quiet_start", "22:00").put("unknown", "retain")
        api.respond = { if (it.method == "GET") latest else it.body!! }
        plans.settings(before, obj("goals" to false))
        val update = api.calls.single { it.method == "PUT" }
        assertEquals("$TASKS/settings", update.path)
        assertEquals("22:00", update.body!!.str("quiet_start"))
        assertEquals("retain", update.body.str("unknown"))
        assertFalse(update.body.getBoolean("goals"))
        latest = latest.copyJson().put("capture", "off")
        val e = runCatching { plans.settings(before, obj("capture" to "auto")) }.exceptionOrNull()
        assertTrue(e is WorkConflict)
        assertEquals("off", (e as WorkConflict).latest?.str("capture"))
        assertEquals(1, api.calls.count { it.method == "PUT" })
    }

    @Test fun addingAnIdeaNeverStartsAWorkerAndAttachmentsCheckTheCurrentTask() = runBlocking {
        api.respond = {
            when (it.method) {
                "GET" -> obj("tasks" to array(listOf(task)))
                else -> task.copyJson().put("rev", 4)
            }
        }
        plans.idea("spark", "add")
        assertEquals("$TASKS/ideas/spark/add", api.calls.single().path)
        assertFalse(api.calls.single().body!!.getBoolean("start"))
        plans.link(task, "example.org/room", "Room")
        assertEquals(listOf("GET", "POST"), api.calls.takeLast(2).map { it.method })
        assertEquals("$TASKS/task%20one/attach", api.calls.last().path)
        assertEquals("https://example.org/room", api.calls.last().body!!.str("url"))
        expectFailure<IllegalArgumentException> { plans.link(task, "file:///invalid", "Room") }
        assertEquals(3, api.calls.size)
    }

    @Test fun blockedCreationGoesThroughTriageAndScopesBothWrites() = runBlocking {
        api.respond = {
            obj("task" to if (it.method == "POST") card else card.copyJson().put("status", "blocked"))
        }
        val receipt = board.create("open house", CardForm("Studio", assignee = "ivy"))
        assertNull(receipt.warning)
        assertEquals("blocked", receipt.card!!.status)
        assertEquals(listOf("POST", "PATCH"), api.calls.map { it.method })
        assertEquals("/api/plugins/kanban/tasks?board=open%20house", api.calls.first().path)
        assertEquals("/api/plugins/kanban/tasks/k7?board=open%20house", api.calls.last().path)
        assertTrue(api.calls.first().body!!.getBoolean("triage"))
        assertEquals("blocked", api.calls.last().body!!.status)
        assertTrue(api.calls.all { it.profile == "default" })
    }

    @Test fun aBuildCardAddsOneLinkedReviewBeforeWorkStartsAndReportsAMissingOne() = runBlocking {
        val form = CardForm("Print", start = "ready", assignee = "ivy", reviewer = "otto", project = "p1", hours = "2")
        var reviews = true
        api.respond = { call ->
            when {
                call.path.contains("/dispatch") -> obj("ok" to true)
                call.body!!.has("parents") -> if (reviews) obj("task" to obj("id" to "r")) else error("Offline")
                else -> obj("task" to obj("id" to "p", "title" to "Print", "assignee" to "ivy", "status" to "ready"))
            }
        }
        assertNull(board.create("paper", form).warning)
        assertEquals(listOf("tasks", "tasks", "dispatch"), api.calls.map { it.path.substringAfter("$KANBAN/").substringBefore('?') })
        val (build, review) = api.calls.map { it.body!! }
        assertEquals(listOf("p1", 7200), listOf(build.str("project_id"), build.getInt("max_runtime_seconds")))
        assertEquals(listOf("Review: Print", "otto", "p1", 7200, listOf("p")), listOf(review.title, review.str("assignee"),
            review.str("project_id"), review.getInt("max_runtime_seconds"), review.strings("parents")))
        reviews = false
        api.calls.clear()
        assertTrue(board.create("paper", form).warning.orEmpty().contains("review card"))
        assertEquals(1, api.calls.count { it.body!!.has("parents") })
        for (hours in listOf("0", "73", "1.5", "x")) assertNotNull(form.copy(hours = hours).validate())
        assertFalse(CardForm("Print").createBody().let { it.has("project_id") || it.has("max_runtime_seconds") })
    }

    @Test fun boardIdsMatchTheSharedCatalogAndNeverReplaceTheDefault() {
        assertEquals("cafe-ink", NewBoard.suggestion("  Café & Ink!  "))
        assertEquals("board-4-prints", NewBoard.suggestion("4 prints"))
        assertNull(NewBoard("Winter", "winter_proofs-1").issue())
        for (slug in listOf("default", "", "Snow", "1", "x/y", "a b", "a".repeat(49)))
            assertNotNull(NewBoard("Winter", slug).issue())
    }

    @Test fun newBoardNeedsAFreshFreeIdAndMatchingReadback() = runBlocking {
        var boards = listOf(obj("name" to "Studio", "slug" to "default"))
        api.respond = { call ->
            assertEquals(KANBAN + "/boards", call.path)
            if (call.method == "POST") {
                assertEquals("extra", call.body!!.str("slug"))
                assertEquals("Extra", call.body.str("name"))
                assertEquals(2, call.body.length())
                boards = boards + call.body
                obj("ok" to true)
            } else obj("boards" to array(boards))
        }
        val draft = NewBoard("Extra", "extra")
        assertEquals("extra", board.addBoard(draft))
        expectFailure<IllegalArgumentException> { board.addBoard(draft) }
        assertEquals(listOf("GET", "POST", "GET", "GET"), api.calls.map { it.method })
    }

    @Test fun unconfirmedNewBoardIsNeverPostedAgain() = runBlocking {
        api.respond = { obj("boards" to array(listOf(obj("name" to "Studio", "slug" to "default")))) }
        expectFailure<WorkUnconfirmed> { board.addBoard(NewBoard("Extra", "extra")) }
        assertEquals(1, api.calls.count { it.method == "POST" })
    }

    @Test fun aConfirmedReadyCardNudgesOnlyItsBoardAndFailureKeepsItsReceipt() = runBlocking {
        val ready = CardForm("Print", start = "ready", assignee = "ivy")
        api.respond = { call ->
            if (call.path.endsWith("tasks?board=paper")) obj("task" to obj("id" to "p", "title" to "Print",
                "assignee" to "ivy", "status" to "ready")) else {
                assertEquals(KANBAN + "/dispatch?board=paper", call.path)
                assertEquals(0, call.body!!.length())
                throw IllegalStateException("Offline")
            }
        }
        val saved = board.create("paper", ready)
        assertEquals("p", saved.card?.id)
        assertTrue(saved.warning.orEmpty().contains("queued"))
        assertEquals(listOf("POST", "POST"), api.calls.map { it.method })
    }

    @Test fun differentReadyCardNeverStartsWork() = runBlocking {
        api.respond = { obj("task" to obj("id" to "other", "title" to "Different",
            "assignee" to "ivy", "status" to "ready")) }
        assertNotNull(board.create("paper", CardForm("Print", start = "ready", assignee = "ivy")).warning)
        assertEquals(1, api.calls.size)
    }

    @Test fun missingOrPartialKanbanReceiptNeverReplaysCreateOrDispatches() = runBlocking {
        api.respond = { if (it.method == "POST") obj("task" to card) else error("No confirmation") }
        val result = board.create("board", CardForm("Studio"))
        assertNotNull(result.warning)
        assertEquals(listOf("POST", "PATCH"), api.calls.map { it.method })
        api.calls.clear()
        api.respond = { obj("ok" to true) }
        assertNotNull(board.create("board", CardForm("Studio")).warning)
        assertEquals(listOf("POST"), api.calls.map { it.method })
    }

    @Test fun kanbanProtectedLanesAndCommentedUndoCannotMutate() = runBlocking {
        api.respond = { obj("task" to card, "comments" to array(listOf(obj("body" to "Keep")))) }
        expectFailure<IllegalArgumentException> { board.patch("default", card, obj("status" to "running")) }
        expectFailure<WorkConflict> { board.undo("default", card) }
        assertEquals("GET", api.calls.single().method)
        api.respond = { obj("task" to card.copyJson().put("priority", 4)) }
        expectFailure<WorkConflict> { board.action("default", card, "reassign", "ivy") }
        assertFalse(api.calls.any { it.method != "GET" })
    }

    @Test fun kanbanCommentsLogAndAttachmentsKeepTheBoardSelected() = runBlocking {
        val file = obj("id" to "a", "filename" to "studio.txt")
        api.respond = {
            when {
                it.method == "UPLOAD" -> obj("attachment" to file)
                it.method == "DOWNLOAD" -> obj("text" to "Room")
                it.path.contains("/log?") -> obj("exists" to true, "content" to "Step 1\nAuthorization: example")
                it.path.contains("/comments?") -> obj("task_id" to "k7")
                else -> obj("task" to card, "attachments" to array(listOf(file)))
            }
        }
        board.action("house", card, "comments", " Looks good ")
        assertEquals("Looks good", api.calls.last().body!!.str("body"))
        val log = board.log("house", "k7")
        assertFalse(log.contains("example"))
        assertEquals("$KANBAN/tasks/k7/log?tail=16384&board=house", api.calls.last().path)
        board.attach("house", card, WorkFile("studio.txt", "Room".toByteArray()))
        assertEquals("$KANBAN/tasks/k7/attachments?board=house", api.calls.last().path)
        assertArrayEquals("Room".toByteArray(), board.attachment("house", card, file, false))
        assertEquals("$KANBAN/attachments/a?board=house", api.calls.last().path)
        assertTrue(api.calls.all { it.profile == "default" && it.path.endsWith("board=house") })
    }
}

class WorkJobApiTest {
    private val api = RecordingApi()
    private val client = WorkClient(api)
    private val jobs = JobRepository(client)
    private val job = obj("id" to "weekly", "profile" to "ivy", "name" to "Studio", "enabled" to true,
        "prompt" to "Prepare supplies", "schedule" to obj("expr" to "0 9 * * 1"), "deliver" to "local",
        "hermes_home" to "/srv/ivy", "repeat" to obj("times" to 4, "completed" to 0))

    @Test fun jobsRequireExactProfileAndIdEvenForTheDefaultProfile() = runBlocking {
        api.respond = { obj("items" to array(listOf(job, job.copyJson().put("id", "other").put("profile", "default")))) }
        expectFailure<WorkConflict> { jobs.owned("default", "weekly", true) }
        assertEquals(Call("/api/cron/jobs", "GET", "default", null), api.calls.single())
        expectFailure<IllegalArgumentException> { jobs.owned("all", "weekly") }
        expectFailure<IllegalArgumentException> { jobs.owned("ivy", "../weekly") }
        api.respond = { obj("items" to array(listOf(job, job.copyJson()))) }
        expectFailure<WorkConflict> { jobs.action(job, "trigger") }
        assertEquals(2, api.calls.size)
        assertTrue(api.calls.all { it.method == "GET" })
    }

    @Test fun ownerOrReadOnlyChangesStopWritesAndAccountSwitchStopsBackgroundReads() = runBlocking {
        api.respond = { obj("items" to array(listOf(job)), "read_only" to true) }
        expectFailure<IllegalStateException> { jobs.action(job, "pause") }
        api.profile = "ops"
        expectFailure<IllegalStateException> { jobs.list("ivy") }
        assertEquals(1, api.calls.size)
        assertEquals("GET", api.calls.single().method)
    }

    @Test fun scriptOnlyUpdatesDoNotReplaceTheScriptOrEmptyToolList() = runBlocking {
        val script = job.copyJson().put("script", "studio.py").put("no_agent", true)
            .put("enabled_toolsets", array(listOf<Any>())).put("timezone", "Europe/Paris")
        var current = script
        api.respond = { if (it.method == "GET") obj("items" to array(listOf(current))) else current }
        val edit = JobForm.read(script).copy(name = "Workshop")
        jobs.save("ivy", script, edit)
        assertEquals("PUT", api.calls.last().method)
        assertEquals("/api/cron/jobs/weekly", api.calls.last().path)
        assertTrue(sameValue(obj("updates" to obj("name" to "Workshop")), api.calls.last().body))
        current = script.copyJson().put("script", "updated.py")
        expectFailure<WorkConflict> { jobs.save("ivy", script, edit) }
        assertEquals(1, api.calls.count { it.method == "PUT" })
        assertTrue(api.calls.all { it.profile == "ivy" })
    }

    @Test fun scheduledRunChecksDefinitionButToleratesRepeatProgressAndNeverRetries() = runBlocking {
        var current = job.copyJson()
        current.getJSONObject("repeat").put("completed", 1)
        api.respond = {
            if (it.method == "POST") error("Timed out")
            obj("items" to array(listOf(current)))
        }
        expectFailure<WorkUnconfirmed> { jobs.action(job, "trigger") }
        assertEquals("/api/cron/jobs/weekly/trigger", api.calls.last().path)
        current.getJSONObject("repeat").put("times", 10)
        expectFailure<WorkConflict> { jobs.action(job, "trigger") }
        current = job.copyJson().put("manual_run_at", "now")
        expectFailure<IllegalArgumentException> { jobs.action(job, "trigger") }
        current = job.copyJson().put("enabled", false)
        expectFailure<IllegalArgumentException> { jobs.action(current, "trigger") }
        assertEquals(1, api.calls.count { it.method == "POST" })
    }

    @Test fun scheduleUndoRefusesAJobWhichHasAlreadyRun() = runBlocking {
        api.respond = { obj("items" to array(listOf(job.copyJson().put("last_run_at", "2026-09-12T08:00:00Z")))) }
        expectFailure<WorkConflict> { jobs.action(job, "undo") }
        assertEquals("GET", api.calls.single().method)
    }

    @Test fun blueprintMustStillMatchReviewedDefinitionAtTheTimeOfScheduling() = runBlocking {
        val blueprint = obj("key" to "agenda", "title" to "Agenda",
            "fields" to array(listOf(obj("name" to "topic", "label" to "Topic"))))
        var current = blueprint.copyJson().put("title", "New agenda")
        api.respond = { if (it.method == "GET") obj("blueprints" to array(listOf(current))) else job }
        val values = mapOf("topic" to "Studio")
        expectFailure<WorkConflict> { jobs.instantiate("ivy", blueprint, values) }
        assertEquals("GET", api.calls.single().method)
        current = blueprint
        jobs.instantiate("ivy", blueprint, values)
        val create = api.calls.single { it.method == "POST" }
        assertEquals("/api/cron/blueprints/instantiate", create.path)
        assertTrue(sameValue(obj("blueprint" to "agenda", "values" to obj("topic" to "Studio")), create.body))
    }

    @Test fun historyRestrictsOutputToAnExistingRunInTheChosenProfile() = runBlocking {
        val output = obj("id" to "cron_output:weekly:2026-12-12_11-00-02")
        val file = "/srv/ivy/cron/output/weekly/2026-12-12_11-00-02.md"
        api.respond = {
            when {
                it.path == JOBS -> obj("items" to array(listOf(job)))
                it.path == "$JOBS/weekly/runs?limit=100" -> obj("runs" to array(listOf(
                    obj("id" to "session", "profile" to "ivy"), obj("id" to "private", "profile" to "ops"),
                    obj("id" to "cron_output:other:2026-12-12_11-00-02"), output)))
                it.path == "/api/fs/read-text?path=${escaped(file)}" -> obj("path" to file, "text" to "Complete\nAuthorization: example")
                else -> error("Unexpected call")
            }
        }
        assertEquals(listOf("session", output.id), jobs.runs(job).map { it.runId })
        expectFailure<WorkConflict> { jobs.output(job, obj("id" to "missing")) }
        val previousCalls = api.calls.size
        val answer = jobs.output(job, output)
        assertEquals(3, api.calls.size - previousCalls)
        assertEquals(output.id, answer.run.runId)
        assertTrue(answer.text.contains("Complete"))
        assertFalse(answer.text.contains("example"))
        assertEquals(1, api.calls.count { it.path.startsWith("/api/fs/") })
        assertTrue(api.calls.all { it.profile == "ivy" })
        assertTrue(runCatching { outputPath(job, obj("id" to output.id + "/another")) }.isFailure)
    }

    @Test fun inboxReadsUseTheSelectedOwnerExcludeToolMessagesAndVerifyLegacyAcknowledgements() = runBlocking {
        val delivery = obj("session_id" to "s-1", "unread" to true, "job_name" to "Summary")
        api.respond = {
            when (it.path) {
                "inbox.list" -> obj("items" to array(listOf(delivery, obj("session_id" to "other", "profile" to "ivy"))))
                "inbox.read" -> {
                    delivery.put("unread", !it.body!!.getBoolean("read"))
                    obj("ok" to true)
                }
                "/api/sessions/s-1/messages?limit=100&order=newest" -> obj("messages" to array(listOf(
                    obj("role" to "assistant", "content" to "Final"), obj("role" to "tool", "content" to "Hidden"),
                    obj("role" to "assistant", "content" to array(listOf(obj("type" to "text", "text" to "First")))))))
                else -> error("Unexpected call")
            }
        }
        assertEquals("First\n\nFinal", jobs.delivery("ops", "s-1"))
        assertFalse(api.calls.any { it.path == "inbox.read" })
        jobs.setRead("ops", "s-1", true)
        val write = api.calls.single { it.path == "inbox.read" }
        assertTrue(sameValue(obj("session_id" to "s-1", "read" to true, "profile" to "ops"), write.body))
        assertEquals("inbox.list", api.calls.last().path)
        assertTrue(api.calls.all { it.profile == "ops" })
        api.respond = { obj("session_id" to "unrelated", "unread" to false) }
        expectFailure<WorkUnconfirmed> { jobs.setRead("ops", "s-1", true) }
    }

    @Test fun anUncertainSchedulingResponseNeverPostsTwice() = runBlocking {
        api.respond = { error("Connection dropped") }
        expectFailure<WorkUnconfirmed> { jobs.save("ivy", null, JobForm("Weekly", "Summarize the studio calendar")) }
        assertEquals(JOBS, api.calls.single().path)
        assertEquals("POST", api.calls.single().method)
        assertEquals("ivy", api.calls.single().profile)
    }

    @Test fun staleInboxPageCannotImmediatelyReverseAnAcknowledgedChange() = runBlocking {
        var unread = true
        api.respond = {
            when (it.path) {
                "inbox.read" -> obj("session_id" to "stable", "unread" to false)
                else -> obj("items" to array(listOf(obj("session_id" to "stable", "unread" to unread))),
                    "unread_count" to if (unread) 1 else 0)
            }
        }
        jobs.setRead("ivy", "stable", true)
        assertEquals(0, jobs.inbox("ivy").unread)
        assertEquals(1, jobs.inbox("ops").unread)
        unread = false
        assertFalse(jobs.inbox("ivy").rows.single().optBoolean("unread"))
        unread = true
        assertTrue(jobs.inbox("ivy").rows.single().optBoolean("unread"))
        assertEquals(1, api.calls.count { it.path == "inbox.read" })
    }

    @Test fun mismatchedResultsFailBeforeLoadingAnyOtherSessions() = runBlocking {
        api.respond = {
            if (it.path == JOBS) obj("items" to array(listOf(job)))
            else obj("profile" to "ops", "items" to array(listOf(obj("session_id" to "wrong"))))
        }
        expectFailure<IllegalArgumentException> { jobs.delivery("ivy", "wrong") }
        expectFailure<IllegalArgumentException> { jobs.runs(job) }
        assertFalse(api.calls.any { it.path.startsWith("/api/sessions/") })
    }

    @Test fun refreshingTheParentConnectionKeepsTheOriginalAccountBoundary() = runBlocking {
        var latest = api
        val repo = JobRepository(WorkClient(api) { latest })
        val replacement = RecordingApi(accountId = api.accountId)
        replacement.respond = { obj("items" to array(listOf(job))) }
        latest = replacement
        assertEquals("weekly", repo.list("ivy").jobs.single().id)
        assertTrue(api.calls.isEmpty())
        latest = RecordingApi()
        expectFailure<IllegalStateException> { repo.list("ivy") }
        assertTrue(latest.calls.isEmpty())
    }

    @Test fun undoCompletionUsesTheReturnedRevisionAndRestoresTheOverdueTask() = runBlocking {
        val api = RecordingApi(demo = true)
        val plans = PlanRepository(WorkClient(api))
        val original = plans.fetch()
        val before = original.task("pickup")!!
        val done = plans.patch(before, obj("status" to "done"))
        assertEquals(before.rev + 1, done.rev)
        assertTrue(plans.fetch().task("pickup")!!.done)
        val restored = plans.patch(done, obj("status" to "open"))
        val fresh = PlanRepository(WorkClient(api)).fetch().task("pickup")!!
        assertEquals(done.rev + 1, restored.rev)
        val completed = original.withSavedTask(done)
        assertTrue(completed.task("pickup")!!.done)
        assertFalse(original.task("pickup")!!.done)
        val reopened = completed.withSavedTask(restored)
        assertFalse(reopened.withSavedTask(done).task("pickup")!!.done)
        assertEquals(original.tasks.map { it.id }, reopened.tasks.map { it.id })
        assertEquals(restored.rev, fresh.rev)
        assertEquals(before.str("due"), fresh.str("due"))
        assertEquals("open", fresh.status)
        assertFalse(fresh.done)
        assertTrue(fresh.isNull("done_at"))
        assertTrue(api.calls.isEmpty())
    }

    @Test fun demoPlansBoardsJobsAndResultsShareOnlyTheirFictionalAccount() = runBlocking {
        val source = RecordingApi(demo = true)
        val demo = WorkClient(source)
        val plans = PlanRepository(demo)
        val board = BoardRepository(demo)
        val repo = JobRepository(demo)
        val goal = plans.save(PlanKind.GOAL, null, GoalForm("Demo launch").wire(true, true)).item
        val task = plans.save(PlanKind.TASK, null, TaskForm("Lock up", goal = goal.id).wire(plans.fetch())).item
        assertEquals(task.id, PlanRepository(WorkClient(source)).fetch().linked(goal.id).single().id)
        plans.patch(task, obj("status" to "done"))
        assertTrue(plans.fetch().task(task.id)!!.done)
        val boardId = board.fetch().slug
        val saved = board.create(boardId, CardForm("Place sign")).card!!
        assertEquals("blocked", saved.status)
        board.undo(boardId, saved)
        assertFalse(board.fetch().cards.any { it.id == saved.id })
        val baseline = repo.inbox("ivy").unread
        val schedule = repo.save("ivy", null, JobForm("Weekly report", "Report on paint", deliver = "inbox"))
        repo.action(schedule, "trigger")
        val after = JobRepository(WorkClient(source)).inbox("ivy")
        assertEquals(baseline + 1, after.unread)
        val session = after.rows.first { it.str("job_id") == schedule.id }.str("session_id")
        assertTrue(repo.delivery("ivy", session).contains("Demo run complete"))
        repo.setRead("ivy", session, true)
        assertEquals(baseline, repo.inbox("ivy").unread)
        val other = PlanRepository(WorkClient(RecordingApi(demo = true))).fetch()
        assertFalse(other.goals.any { it.title == "Demo launch" })
        assertTrue(source.calls.isEmpty())
    }
}
