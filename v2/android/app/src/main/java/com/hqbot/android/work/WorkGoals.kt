package com.hqbot.android.work

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale
import org.json.JSONObject

internal val goalFilters = listOf("all" to "All goals", "active" to "Active", "paused" to "Someday",
    "achieved" to "Achieved", "let_go" to "Let go")

internal fun goalMatches(goal: JSONObject, query: String, plan: PlanSnapshot) = query.isBlank() ||
    parts(goal.title, goal.str("why"), goal.str("lead"), goal.strings("helpers").joinToString(" "),
        goal.rows("milestones").joinToString(" ") { it.title }, plan.linked(goal.id).joinToString(" ") { it.title })
        .contains(query.trim(), ignoreCase = true)

@Composable
internal fun GoalList(state: Planner, plan: PlanSnapshot) {
    if (!plan.hasGoals) {
        val off = !plan.settings.optBoolean("goals", true)
        EmptyGroup(if (off) "Goals are off" else "Goals unavailable",
            if (off) "Enable Goals in shared Task settings." else "Check that the gateway’s HQ add-on supports Goals.",
            if (off && !plan.raw.readOnly()) "Task settings" else "Refresh") {
            if (off && !plan.raw.readOnly()) state.host.push { TaskSettings(state, plan) } else state.refresh()
        }
        return
    }
    val matches = plan.goals.filter {
        (state.goalFilter == "all" || it.status == state.goalFilter) && goalMatches(it, state.finder.query, plan)
    }
    SearchBox(state.finder, "Search goals, milestones and tasks") { matches.firstOrNull()?.let { state.openGoal(it.id) } }
    if (!state.goalsOnly) Chips(goalFilters, state.goalFilter) { state.goalFilter = it }
    WorkList(state = state.rootList()) {
        item {
            ScopeLine(if (plan.canWrite) "Shared across Bots" else "Shared across Bots · Read-only")
            if (state.finder.query.isBlank()) plan.offers.filter {
                it.str("state") == "new" && it.str("kind") == "goal"
            }.forEach { OfferCard(state, plan, it) }
        }
        goalFilters.drop(1).forEach { (status, title) ->
            val group = matches.filter { it.status == status || status == "active" && it.status !in goalStatuses }
            if (group.isNotEmpty()) {
                item { Heading(title) }
                items(group) { GoalRow(state, plan, it) }
            }
        }
        if (matches.isEmpty()) item {
            if (plan.goals.isEmpty()) EmptyGroup("No goals yet", "Track a target, plan milestones and link tasks.",
                if (plan.canWrite) "New goal" else null) { state.editGoal() }
            else EmptyGroup("No matching goals", "Change the search or status filter.", "Show all") {
                state.finder.close()
                state.goalFilter = "all"
            }
        }
    }
}

@Composable
internal fun GoalShelf(state: Planner, plan: PlanSnapshot, goals: List<JSONObject>) {
    ScopeLine("Active goals") { Action("All goals") { state.show("goals") } }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        goals.take(8).forEach { goal ->
            val progress = goalProgress(goal, plan.linked(goal.id))
            Surface(onClick = { state.openGoal(goal.id) }, modifier = Modifier.width(212.dp),
                shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.secondaryContainer) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Text(goal.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    LinearProgressIndicator(progress = { progress.fraction?.toFloat() ?: 0f },
                        modifier = Modifier.fillMaxWidth().semantics { contentDescription = progress.label })
                    Text(progress.label, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
internal fun GoalRow(state: Planner, plan: PlanSnapshot, goal: JSONObject) {
    val progress = goalProgress(goal, plan.linked(goal.id))
    WorkRow(goal.title, parts(progress.label, dateLabel(goal.str("due")), progress.pace, goal.str("lead")),
        onClick = { state.openGoal(goal.id) }, leading = {
            Box(Modifier.padding(8.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(progress = { progress.fraction?.toFloat() ?: 0f }, modifier = Modifier.size(42.dp),
                    strokeWidth = 3.dp, trackColor = MaterialTheme.colorScheme.outlineVariant)
                Text(progress.fraction?.let { "${(it * 100).toInt()}%" } ?: "–", style = MaterialTheme.typography.labelSmall)
            }
        })
}

@Composable
internal fun GoalDetails(state: Planner, place: PlanPlace.Goal) {
    val id = place.id
    val plan = state.load.data ?: return
    val host = state.host
    val goal = plan.goal(id)
    var tab by remember(place) { mutableStateOf(place.section) }
    SideEffect { place.section = tab }
    val editable = goal != null && goal.rev >= 0 && plan.canWrite
    Column {
        DetailTop("Goal") {
            if (goal != null) com.hqbot.android.PinWorkItem("goals", goal.id)
            WorkIcon(Icons.Outlined.Refresh, "Refresh goal", !state.load.loading) { state.refresh() }
            if (editable) WorkIcon(Icons.Outlined.Edit, "Edit goal") { state.editGoal(goal) }
        }
        LoadStatus(state.load, "goal")
        if (goal == null) {
            EmptyGroup("Goal unavailable", "The goal may have been removed or disabled.", "Back") { host.pop() }
            return@Column
        }
        val tasks = plan.linked(id)
        val progress = goalProgress(goal, tasks)
        val milestones = goal.rows("milestones")
        val current = milestones.firstOrNull { !it.optBoolean("done") }
        val next = current?.let { stone -> tasks.firstOrNull { it.str("milestone") == stone.id && !it.done } }
            ?: tasks.firstOrNull { it.str("milestone").isEmpty() && !it.done }
        val sections = listOf("Details", "Milestones", "Tasks", "Activity")
        Chips(sections.map { it to it }, tab) { tab = it }
        key(tab) {
            WorkList {
                item {
                    WorkGroup {
                        Text(goal.title, style = MaterialTheme.typography.titleLarge)
                        Hint(parts(goal.status.human(), dateLabel(goal.str("due")), progress.pace))
                        LinearProgressIndicator(progress = { progress.fraction?.toFloat() ?: 0f }, modifier = Modifier.fillMaxWidth())
                        Text(parts(progress.fraction?.let { "${(100 * it).toInt()}%" }, progress.label), style = MaterialTheme.typography.bodyMedium)
                        if (editable) Actions {
                            Action("Add task") { state.newTask(TaskForm(goal = id, bot = host.client.primary)) }
                            Action("Link task") { host.push { LinkTask(state, goal, "") } }
                        }
                    }
                }
                when (tab) {
                    "Details" -> item {
                        if (goal.str("why").isNotBlank()) WorkGroup {
                            Hint("Why it matters")
                            SelectionContainer { Text(goal.str("why")) }
                        }
                        val offer = goal.optJSONObject("offer")
                        if (offer != null && !offer.optBoolean("kept") && editable) WorkGroup {
                            val what = milestones.firstOrNull { it.id == offer.str("what") }?.title ?: goal.title
                            Text(offer.str("text").ifBlank { "Does “$what” look done?" })
                            Actions {
                                Action("Mark done") {
                                    host.ask("Mark “$what” done?", "This updates the shared goal.", "Mark done") {
                                        state.patchGoal(goal, obj("offer_answer" to "done"), "Progress saved.")
                                    }
                                }
                                Action("Not yet") { state.patchGoal(goal, obj("offer_answer" to "keep"), "Kept open.") }
                            }
                        }
                        plan.offers.filter { it.str("goal") == id && it.str("state") == "new" }.forEach { OfferCard(state, plan, it) }
                        if (current != null) WorkRow(current.title, "Current milestone", onClick = { tab = "Milestones" })
                        if (next != null) WorkRow(next.title, "Next task", onClick = { state.openTask(next.id) })
                        if (milestones.isNotEmpty() && current == null && goal.status == "active") {
                            Hint("All milestones are done. Mark the goal achieved when you’re ready.")
                        }
                        goal.optJSONObject("measure")?.let { m ->
                            WorkGroup {
                                Text("Progress", style = MaterialTheme.typography.titleMedium)
                                Hint("Started at ${m.str("start", "0")} · ${progress.label}")
                                if (editable) Action("Update number") { host.push { UpdateNumber(state, goal) } }
                                m.rows("history").takeLast(6).asReversed().forEach { reading ->
                                    Hint(parts(reading.str("value"), dateLabel(reading.str("at"))))
                                }
                            }
                        }
                        val stands = goal.optJSONObject("stands")
                        val update = stands?.str("text").orEmpty().ifBlank { goal.str("stands") }
                        if (update.isNotBlank()) WorkGroup {
                            Text("Where it stands", style = MaterialTheme.typography.titleMedium)
                            Text(masked(update))
                            val upcoming = stands?.str("next").orEmpty().ifBlank { goal.str("next") }
                            if (upcoming.isNotBlank()) Hint("Next · ${masked(upcoming)}")
                            Hint(parts(stands?.str("by"), dateLabel(stands?.str("at").orEmpty())))
                        }
                        WorkGroup {
                            Text("Team", style = MaterialTheme.typography.titleMedium)
                            Hint(goal.str("lead").orNull()?.let { "Lead · $it" } ?: "No lead")
                            val helpers = goal.strings("helpers")
                            if (helpers.isNotEmpty()) Hint("Helpers · ${helpers.joinToString()}")
                            goal.optJSONObject("review")?.let { review ->
                                Hint("Weekly check-in · ${weekdayName(review.optInt("day"))} at ${review.str("time")} on the gateway")
                            }
                            goal.optJSONObject("checkin")?.let { check ->
                                Hint(parts("Last check-in", check.str("state").human(), dateLabel(check.str("at"))))
                            }
                            if (goal.str("lead").isNotBlank()) {
                                if ((goal.optJSONObject("chat")?.length() ?: 0) > 0 || (!goal.has("chat") && !goal.optBoolean("chat_known") &&
                            host.planChats?.local?.has("goal." + goal.id) == true))
                                    Action("Open goal chat") { state.conversation(PlanKind.GOAL, goal) }
                                if (editable) Action("Draft a planning request") {
                                    state.conversation(PlanKind.GOAL, goal,
                                        "Please suggest the next steps for “${goal.title}”. Let me review them before adding tasks.", plan = true)
                                }
                                if (editable) Action("Research & plan") {
                                    state.conversation(
                                        PlanKind.GOAL,
                                        goal,
                                        "Lead autonomous project work for “${goal.title}” starting with deep research. " +
                                            "Inspect local context and cite relevant docs/sources, record a concise Research Brief " +
                                            "on the Goal Page (goals_update with stands and page), ask only about unresolved " +
                                            "decisions, then offer a verifiable plan (goals_offer, kind \"plan\"). " +
                                            "Do not execute irreversible actions without my approval.",
                                        plan = true,
                                    )
                                }
                            } else if (editable) Action("Choose a lead") { state.editGoal(goal) }
                        }
                        if (editable) WorkGroup {
                            Choice("Status", goal.status, goalStatuses.map { it to it.human() }) { status ->
                                if (status != goal.status) host.ask("Mark this goal ${status.human()}?",
                                    "This changes “${goal.title}” across all Bots. Linked tasks keep their completion state.",
                                    "Mark ${status.human()}") { state.patchGoal(goal, obj("status" to status), "Goal updated.") }
                            }
                            Action("Delete goal", danger = true) { state.delete(goal, PlanKind.GOAL) }
                        }
                    }
                    "Milestones" -> {
                        if (editable) item { Action("Edit milestones") { state.editGoal(goal) } }
                        items(milestones) { stone ->
                            val linked = tasks.filter { it.str("milestone") == stone.id }
                            val done = stone.optBoolean("done")
                            WorkGroup {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    WorkIcon(if (done) Icons.Outlined.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
                                        if (done) "Reopen ${stone.title}" else "Complete ${stone.title}", editable) {
                                        val changed = GoalForm.read(goal).milestones.map { if (it.id == stone.id) it.copy(done = !done) else it }
                                        state.patchGoal(goal, obj("milestones" to array(changed.map { it.wire() })), "Milestone updated.")
                                    }
                                    Text(stone.title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                                }
                                Hint(parts(dateLabel(stone.str("due")), "${linked.count { it.done }} of ${linked.size} tasks done"))
                                if (!done && linked.isNotEmpty() && linked.all { it.done }) Hint("All linked tasks are complete. Mark this milestone done when ready.")
                                linked.forEach { TaskRow(state, plan, it) }
                                if (editable) Actions {
                                    Action("Add task") { state.newTask(TaskForm(goal = id, milestone = stone.id, bot = host.client.primary)) }
                                    Action("Link task") { host.push { LinkTask(state, goal, stone.id) } }
                                }
                            }
                        }
                        if (milestones.isEmpty()) item { EmptyGroup("No milestones yet", "Edit the goal to add a milestone.") }
                    }
                    "Tasks" -> {
                        if (tasks.isEmpty()) item { EmptyGroup("No linked tasks", "Add a task here or link an existing one.") }
                        (milestones.map { it.id to it.title } + ("" to "Other tasks")).forEach { (mid, name) ->
                            val linked = tasks.filter { it.str("milestone") == mid || mid.isBlank() && milestones.none { m -> m.id == it.str("milestone") } }
                            if (linked.isNotEmpty()) {
                                item { Heading(name) }
                                items(linked) { task ->
                                    TaskRow(state, plan, task)
                                    if (editable) Action("Unlink task") {
                                        host.ask("Unlink “${task.title}”?", "This keeps the task in its list.", "Unlink") {
                                            state.patch(task, obj("goal" to null, "milestone" to null), "Task unlinked.")
                                        }
                                    }
                                }
                            }
                        }
                    }
                    "Activity" -> item {
                        HistoryRows(goal.rows("log"))
                        if (goal.rows("log").isEmpty()) EmptyGroup("No activity yet", "Updates to this goal will appear here.")
                    }
                }
            }
        }
    }
}

@Composable
private fun LinkTask(state: Planner, goal: JSONObject, initial: String) {
    val host = state.host
    val plan = state.load.data ?: return
    var target by remember { mutableStateOf(initial) }
    val finder = remember { Finder().apply { open = true } }
    val candidates = plan.tasks.filter { t ->
        t.title.contains(finder.query.trim(), true) && (t.str("goal") != goal.id || t.str("milestone") != target)
    }
    Column {
        DetailTop("Link task") { WorkIcon(Icons.Outlined.Search, "Search tasks") { finder.open = true } }
        Choice("Milestone", target, listOf("" to "No milestone") + goal.rows("milestones").map { it.id to it.title }) { target = it }
        SearchBox(finder, "Find a task")
        WorkList {
            items(candidates) { task ->
                val from = plan.goal(task.str("goal"))
                WorkRow(task.title, parts(from?.title, task.status.human()), onClick = {
                    fun link() {
                        val changes = obj("goal" to goal.id, "milestone" to target.orNull())
                        host.submit({ state.repository.patch(task, changes) }, state::failed) {
                            host.pop()
                            state.refresh()
                            host.info("Linked to ${goal.title}.")
                        }
                    }
                    if (from != null) host.ask("Move “${task.title}”?", "Replace its current link to “${from.title}” with “${goal.title}”.",
                        "Move task", proceed = ::link) else link()
                })
            }
            if (candidates.isEmpty()) item { EmptyGroup("No matching tasks", "Try a different search or add a new task.") }
        }
    }
}

@Composable
private fun UpdateNumber(state: Planner, goal: JSONObject) {
    val original = goal.getJSONObject("measure").str("now")
    var value by remember { mutableStateOf(original) }
    val number = value.toDoubleOrNull()?.takeIf { it.isFinite() }
    WorkEditor("Update progress", "Save", original != value, original != value && number != null, {
        state.host.submit({ state.repository.patchGoal(goal, obj("measure_now" to number)) }, state::failed) {
            state.host.pop()
            state.refresh()
            state.host.info("Progress saved.")
        }
    }) {
        Text(goal.title, style = MaterialTheme.typography.titleMedium)
        Field("Current number", value, { value = it }, keyboard = KeyboardType.Decimal,
            error = if (number == null) "Enter a number." else null)
    }
}

private fun weekdayName(day: Int) = DayOfWeek.of(day.coerceIn(0, 6) + 1).getDisplayName(TextStyle.FULL, Locale.getDefault())


@Composable
internal fun GoalEditor(state: Planner, place: PlanPlace.EditGoal) {
    val original = place.base
    val plan = state.load.data ?: return
    val host = state.host
    var base by place::base
    val before = remember(base) { base?.let { GoalForm.read(it) } ?: GoalForm() }
    var draft by place::draft
    var conflict by place::conflict
    val dirty = draft != before
    val error = draft.validate()
    val changes = if (error != null) obj() else if (original == null) draft.wire(plan.teams, true)
        else draft.wire(plan.teams, false).delta(before.wire(plan.teams, false))
    fun save() {
        val editing = base
        val fields = changes.copyJson()
        // A lead assignment can enable a gateway default review. Send the explicit off choice as well.
        if (fields.has("lead")) {
            fields.put("helpers", array(draft.helpers))
            fields.put("review", if (draft.review && draft.lead.isNotBlank()) obj(
                "day" to draft.reviewDay, "time" to draft.reviewTime.toString()
            ) else JSONObject.NULL)
        }
        fun perform() {
            host.submit({ state.repository.save(PlanKind.GOAL, editing, fields) }, { e ->
                if (e is WorkConflict) conflict = e.latest
                if (editing == null) host.problem("Your draft is still here. Check Goals before retrying. ${e.workReason()}")
                else state.failed(e)
            }) { receipt ->
                host.pop()
                state.refresh()
                if (receipt.warning != null) host.problem(receipt.warning)
                else host.info(if (editing == null) "Goal added." else "Goal updated.")
            }
        }
        val warnings = buildList {
            if (before.milestones.any { old -> draft.milestones.none { it.id == old.id } }) {
                add("Tasks linked to removed milestones will stay under the goal.")
            }
            if (before.measured && !draft.measured) add("This removes the saved measure and its history.")
            if (draft.review && (draft.lead != before.lead || draft.review != before.review ||
                    draft.reviewDay != before.reviewDay || draft.reviewTime != before.reviewTime)) {
                add("${draft.lead} can perform weekly check-ins. Model charges may apply.")
            }
            if (draft.auto && (!before.auto || draft.lead != before.lead)) add("The team can add tasks without asking first.")
        }
        if (warnings.isEmpty()) perform() else host.ask("Save these goal changes?", warnings.joinToString("\n\n"), "Save goal", proceed = ::perform)
    }
    WorkEditor(if (original == null) "New goal" else "Edit goal", "Save goal", dirty,
        plan.canWrite && error == null && changes.length() > 0 && conflict == null, ::save) {
        conflict?.let { latest ->
            ConflictBox(base ?: latest, latest, changes, canCombine = error == null, useLatest = {
                base = latest
                draft = GoalForm.read(latest)
                conflict = null
            }, combine = {
                base = latest
                draft = GoalForm.read(latest.withChanges(changes))
                conflict = null
            })
        }
        Field("Goal title", draft.title, { draft = draft.copy(title = it) }, tag = "goals.title")
        if (original == null && draft.due == null) {
            val read = remember(draft.title) { parseTaskInput(draft.title, goal = true) }
            if (read.day != null) Action("Use ${localDay(read.day)}") { draft = draft.copy(due = read.day, title = read.title) }
        }
        Field("Why it matters", draft.why, { draft = draft.copy(why = it) }, lines = 2)
        WorkGroup {
            DayField("Target date", draft.due) { draft = draft.copy(due = it) }
            val colors = (if (before.color.isBlank()) listOf("" to "Automatic") else emptyList()) + taskColors.map { it to it.human() }
            Choice("Color", draft.color, colors) { draft = draft.copy(color = it) }
            ToggleRow("Track a number", draft.measured) { draft = draft.copy(measured = it) }
            if (draft.measured) {
                Field("Unit", draft.unit, { draft = draft.copy(unit = it) })
                Field("Starting number", draft.start, { draft = draft.copy(start = it) }, keyboard = KeyboardType.Decimal)
                Field("Target", draft.target, { draft = draft.copy(target = it) }, keyboard = KeyboardType.Decimal)
                Field("Current number", draft.current, { draft = draft.copy(current = it) }, keyboard = KeyboardType.Decimal)
                Hint("A lower target counts down. Without a number, progress follows milestones or tasks.")
            }
        }
        Heading("Milestones")
        draft.milestones.forEachIndexed { index, stone ->
            fun update(next: Milestone) {
                draft = draft.copy(milestones = draft.milestones.toMutableList().apply { this[index] = next })
            }
            fun move(delta: Int) {
                draft = draft.copy(milestones = draft.milestones.toMutableList().apply { add(index + delta, removeAt(index)) })
            }
            WorkGroup {
                Field("Milestone ${index + 1}", stone.title, { update(stone.copy(title = it)) })
                DayField("Target date", stone.due) { update(stone.copy(due = it)) }
                ToggleRow("Completed", stone.done) { update(stone.copy(done = it)) }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    WorkIcon(Icons.Outlined.ArrowUpward, "Move milestone up", index > 0) { move(-1) }
                    WorkIcon(Icons.Outlined.ArrowDownward, "Move milestone down", index < draft.milestones.lastIndex) { move(1) }
                    Spacer(Modifier.weight(1f))
                    Action("Remove", danger = true) {
                        draft = draft.copy(milestones = draft.milestones.filterIndexed { i, _ -> i != index })
                    }
                }
            }
        }
        Action("Add milestone", draft.milestones.size < 30) { draft = draft.copy(milestones = draft.milestones + Milestone()) }
        if (plan.teams) WorkGroup {
            Text("Team", style = MaterialTheme.typography.titleMedium)
            val profiles = host.client.profiles
            Choice("Lead", draft.lead, listOf("" to "No lead") + profiles.map { it to it }) { owner ->
                draft = draft.copy(lead = owner, helpers = draft.helpers - owner, review = draft.review && owner.isNotBlank())
            }
            val helpers = (profiles + draft.helpers).distinct().filter { it != draft.lead }
            if (helpers.isNotEmpty()) Hint("Helpers · Choose up to five")
            helpers.forEach { bot ->
                ToggleRow(bot, bot in draft.helpers, bot in draft.helpers || draft.helpers.size < 5) { checked ->
                    draft = draft.copy(helpers = if (checked) draft.helpers + bot else draft.helpers - bot)
                }
            }
            if (draft.lead.isNotEmpty() || draft.helpers.isNotEmpty()) {
                ToggleRow("Allow the team to add tasks without asking", draft.auto) { draft = draft.copy(auto = it) }
            }
            if (original != null) ToggleRow("Visible to all Bots", draft.known) { draft = draft.copy(known = it) }
            if (draft.lead.isNotEmpty()) {
                ToggleRow("Weekly check-in", draft.review) { draft = draft.copy(review = it) }
                if (draft.review) {
                    Choice("Day", draft.reviewDay.toString(), (0..6).map { it.toString() to weekdayName(it) }) {
                        draft = draft.copy(reviewDay = it.toInt())
                    }
                    ClockField("Gateway time", draft.reviewTime) { if (it != null) draft = draft.copy(reviewTime = it) }
                    Hint("Your lead can check progress each week. Model charges may apply.")
                }
            }
        }
        if (error != null && dirty) Text(error, color = MaterialTheme.colorScheme.error)
    }
}
