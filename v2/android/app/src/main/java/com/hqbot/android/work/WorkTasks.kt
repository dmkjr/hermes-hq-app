package com.hqbot.android.work

import com.hqbot.android.ActionPage
import com.hqbot.android.pullToSearch

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material.icons.filled.Flag
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalDensity
import com.hqbot.android.LocalBotPortraits
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import org.json.JSONObject

internal class Planner(val host: WorkHost, val goalsOnly: Boolean) {
    val repository = PlanRepository(host.client)
    val load = WorkLoad<PlanSnapshot>()
    val ideas = WorkLoad<JSONObject>()
    val trail = host.drafts.position(goalsOnly)
    var resumed = false
    val finder = Finder().apply { query = trail.search; open = trail.searching }
    var view by mutableStateOf(trail.view)
    var goalFilter by mutableStateOf(trail.goalFilter)
    var filter by mutableStateOf(trail.filter)
    var selectedDay by mutableStateOf(trail.selectedDay)
    var week by mutableIntStateOf(trail.week)
    var waitingOnly by mutableStateOf(trail.waiting)
    var selecting by mutableStateOf(false)
    var selected by mutableStateOf<Set<String>>(emptySet())
    private val drafts = host.drafts.tasks
    var quick: TaskCapture
        get() = drafts[view] ?: TaskCapture()
        set(value) { drafts[view] = value }

    fun show(next: String) {
        view = next
        waitingOnly = false
        finder.close()
        selectedDay = null
        week = 0
        finishSelection()
    }

    fun finishSelection() {
        selected = emptySet()
        selecting = false
    }

    fun refresh() {
        load.refresh()
        ideas.refresh()
    }

    fun openTask(id: String) = visit(PlanPlace.Task(id))
    fun openGoal(id: String) = visit(PlanPlace.Goal(id))
    fun editGoal(base: JSONObject? = null) = visit(PlanPlace.EditGoal(base))
    fun editList(base: JSONObject? = null) = host.push { ListEditor(this, base) }
    fun draftTask(task: JSONObject, choice: String = "") {
        val prompt = when {
            choice.isNotBlank() -> "For “${task.title}”, my choice is $choice."
            task.status == "needs_you" -> "About “${task.title}” — ${task.str("status_note")}\n\nMy answer is "
            task.status == "ready" -> "Let’s review what’s ready for “${task.title}”."
            else -> "Can you help me with “${task.title}”?"
        }
        conversation(PlanKind.TASK, task, prompt)
    }

    fun defaultForm(input: TaskInput = TaskInput("")) = TaskForm(
        title = input.title, day = input.day ?: when (view) {
            "today" -> LocalDate.now()
            "upcoming" -> selectedDay ?: LocalDate.now().plusDays(1)
            else -> null
        }, time = input.time, repeatRule = input.repeatRule,
        bot = host.client.primary, section = if (view.startsWith("list:")) view.removePrefix("list:") else ""
    )

    fun newTask(initial: TaskForm = defaultForm(), fromQuick: TaskCapture? = null) {
        visit(PlanPlace.EditTask(null, initial, fromQuick))
    }

    fun created(task: JSONObject, fromQuick: TaskCapture?) {
        if (quick == fromQuick) quick = TaskCapture()
        waitingOnly = false
        refresh()
        host.haptic()
        if (task.str("who") in setOf("bot", "together")) {
            host.info("Task saved with ${task.str("bot")}.", "Draft request") { draftTask(task) }
        } else {
            host.info("Added “${task.title}”", "Undo") {
                host.submit({ repository.remove(PlanKind.TASK, task, undo = true) }, ::failed) {
                    if (fromQuick != null && quick.text.isBlank()) quick = fromQuick
                    refresh()
                    host.info("Task removed.")
                }
            }
        }
    }

    fun failed(e: Exception) {
        if (e is WorkConflict || e is WorkUnconfirmed) refresh()
        host.problem(e.workReason())
    }

    fun patch(task: JSONObject, fields: JSONObject, message: String) {
        host.submit({ repository.patch(task, fields) }, ::failed) { saved ->
            load.update { it.withSavedTask(saved) }
            refresh()
            host.info(message)
        }
    }

    fun toggle(task: JSONObject) {
        val markDone = !task.done
        val change = {
            host.submit({ repository.patch(task, obj("status" to if (markDone) "done" else "open")) }, ::failed) { saved ->
                load.update { it.withSavedTask(saved) }
                refresh()
                if (markDone && task.str("repeat").isBlank() && task.status == "open") {
                    host.info("Task completed.", "Undo") { patch(saved, obj("status" to "open"), "Task reopened.") }
                } else host.info(if (markDone) "Task completed." else "Task reopened.")
            }
        }
        if (markDone && (task.status == "working" || task.str("repeat").isNotBlank())) {
            host.ask("Complete “${task.title}”?", if (task.status == "working")
                "This marks the shared task done. Work already underway may continue."
                else "HQ can create the next occurrence of this repeating task.", "Mark done", proceed = change)
        } else change()
    }

    fun patchGoal(goal: JSONObject, fields: JSONObject, message: String) {
        host.submit({ repository.patchGoal(goal, fields) }, ::failed) {
            refresh()
            host.info(message)
        }
    }

    fun delete(base: JSONObject, kind: PlanKind) {
        val warning = if (kind == PlanKind.GOAL) "Tasks will stay in their lists and lose their goal and milestone links."
            else "This removes the shared task and its steps for every Bot. This can’t be undone."
        host.ask("Delete “${base.title}”?", warning, "Delete ${kind.key}", true) {
            host.submit({ repository.remove(kind, base) }, ::failed) {
                host.pop()
                refresh()
                host.info("${kind.key.human()} deleted.")
            }
        }
    }
}

@Composable
internal fun PlanningPage(host: WorkHost, goalsOnly: Boolean, taskAlert: com.hqbot.android.AlertTarget?,
                          onHandled: (com.hqbot.android.AlertTarget) -> Unit, onTasksChanged: (Boolean?) -> Unit,
                          proposal: com.hqbot.android.offers.OfferDestination?,
                          onProposalOpened: (com.hqbot.android.offers.OfferDestination) -> Unit) {
    val state = remember { Planner(host, goalsOnly) }
    state.load.Load { state.repository.fetch() }
    KeepPlanPosition(state, taskAlert != null || proposal != null)
    PlanShortcut(state)
    ResumePlanItem(state)
    val lastHandled by rememberUpdatedState(onHandled)
    val tasksChanged by rememberUpdatedState(onTasksChanged)
    LaunchedEffect(state.load.data) {
        state.load.data?.let { tasksChanged(it.settings.opt("enabled") as? Boolean) }
    }
    val widget = com.hqbot.android.LocalWidgetVisit.current
    LaunchedEffect(widget?.jump, state.load.data) {
        if (widget == null || goalsOnly) return@LaunchedEffect
        val plan = state.load.data ?: return@LaunchedEffect
        widget.consume()
        val target = widget.jump
        if (!plan.enabled || host.busy || host.stack.isNotEmpty()) {
            host.info("The task list is unavailable or busy. Try the widget again after closing this page.")
            return@LaunchedEffect
        }
        state.show(target.choice.selection)
        if (target.task != null) {
            val task = plan.tasks.singleOrNull { target.matches(it.id) }
            if (task == null) host.info("This task is no longer available.") else state.openTask(task.id)
        }
    }
    LaunchedEffect(proposal, state.load.data) {
        val target = proposal ?: return@LaunchedEffect
        val plan = state.load.data ?: return@LaunchedEffect
        when {
            !plan.enabled || host.busy || host.stack.any { it.dirty } -> host.info("Return to the proposal after finishing your edits.")
            target.taskId != null && plan.task(target.taskId) != null -> state.openTask(target.taskId)
            target.goalId != null && plan.goal(target.goalId) != null -> state.openGoal(target.goalId)
            target.sectionId != null && plan.section(target.sectionId) != null -> state.show("list:" + target.sectionId)
            target.taskId != null || target.goalId != null || target.sectionId != null ->
                host.info("This item changed. Check the latest reply.")
        }
        onProposalOpened(target)
    }
    LaunchedEffect(taskAlert) {
        val alert = taskAlert ?: return@LaunchedEffect
        if (host.busy || host.stack.any { it.dirty }) {
            host.info("Finish your task edits before opening a reminder.")
            lastHandled(alert)
            return@LaunchedEffect
        }
        try {
            val plan = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { state.repository.fetch() }
            val task = plan.task(alert.sid)
            val time = task?.let(com.hqbot.android.TaskDeadline::parse)?.at(java.time.ZoneId.systemDefault())
            if (host.busy || host.stack.any { it.dirty }) {
                host.info("Finish your task edits before opening a reminder.")
            } else if (!plan.enabled || time == null || time.toString() != alert.proof) {
                host.info("This task changed or is no longer due.")
                state.refresh()
            } else {
                host.pop(host.stack.size)
                state.show("today")
                state.load.update { plan }
                state.openTask(alert.sid)
            }
        } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
        catch (_: Exception) { host.problem("Couldn’t check this reminder. Refresh Tasks to try again.") }
        lastHandled(alert)
    }
    if (state.view == "ideas" && state.load.data?.hasIdeas == true) state.ideas.Load { state.repository.ideas() }
    val plan = state.load.data
    WorkFrame(host, actions = {
        if (plan != null && !state.selecting) TaskActions(state, plan)
    }) {
        Column(Modifier.fillMaxSize()) {
            if (plan != null) ParkedEdits(state, plan)
            if (plan != null && (!plan.enabled || state.view == "goals")) TaskControls(state, plan)
            LoadStatus(state.load, "Tasks")
            if (plan != null) {
                when {
                    !plan.enabled -> EmptyGroup("Tasks is off", "The shared task list is disabled in HQ.",
                        if (!plan.raw.readOnly()) "Task settings" else null) { host.push { TaskSettings(state, plan) } }
                    state.view == "goals" -> GoalList(state, plan)
                    else -> TaskList(state, plan)
                }
            }
        }
    }
}

private fun taskViews(plan: PlanSnapshot): List<Pair<String, String>> = buildList {
    add("today" to "Today")
    add("upcoming" to "Upcoming")
    add("inbox" to "Inbox")
    if (plan.tasks.any { it.botOwned }) add("bots" to "Bots")
    add("all" to "All tasks")
    add("logbook" to "Logbook")
    if (plan.hasLists) add("lists" to "All lists")
    plan.sections.forEach { add("list:${it.id}" to it.str("name")) }
    if (plan.hasGoals) add("goals" to "Goals")
    if (plan.hasIdeas || plan.offers.isNotEmpty()) add("ideas" to "Suggestions")
}

@Composable
private fun TaskControls(state: Planner, plan: PlanSnapshot, summary: @Composable RowScope.() -> Unit = {}) {
    val host = state.host
    val views = taskViews(plan)
    if (state.selecting) {
        BackHandler { state.finishSelection() }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Action("Cancel") { state.finishSelection() }
            Text("${state.selected.size} selected", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
            Action("Change", state.selected.isNotEmpty()) {
                val selected = state.selected.mapNotNull(plan::task)
                host.push { BatchTasks(state, plan, selected) }
            }
        }
        return
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (state.goalsOnly) {
            MenuButton(goalFilters.firstOrNull { it.first == state.goalFilter }?.second ?: "All goals", Modifier.weight(1f), sectionPicker = true) { close ->
                WorkTabChoice(close)
                goalFilters.forEach { (id, label) -> MenuChoice(label, state.goalFilter == id) {
                    close()
                    state.goalFilter = id
                } }
                MenuChoice("Refresh tasks and goals") { close(); state.refresh() }
                if (!plan.raw.readOnly()) MenuChoice("Task settings") { close(); host.push { TaskSettings(state, plan) } }
            }
        } else {
            MenuButton(views.firstOrNull { it.first == state.view }?.second ?: "Tasks", Modifier.weight(1f), tag = "tasks.view", sectionPicker = true) { close ->
                WorkTabChoice(close)
                views.forEach { (id, name) ->
                    if (id == "lists" || id == "goals") HorizontalDivider()
                    MenuChoice(name, id == state.view) {
                        close()
                        state.show(id)
                    }
                }
                HorizontalDivider()
                MenuChoice("Refresh tasks and goals") { close(); state.refresh() }
                MenuChoice(if (state.view == "lists") "List options" else "Filters and options") {
                    close()
                    host.push { TaskOptions(state, plan) }
                }
            }
        }
        summary()
        if (state.view != "goals" && plan.enabled) {
            WorkIcon(Icons.Outlined.Tune, "Filters and options") { host.push { TaskOptions(state, plan) } }
        } else WorkIcon(Icons.Outlined.Refresh, "Refresh tasks and goals", !state.load.loading) { state.refresh() }
    }
}

@Composable
private fun TaskActions(state: Planner, plan: PlanSnapshot) {
    if (plan.enabled) {
        val searching = state.finder.open && state.view != "goals" && state.view != "lists"
        if (searching) WorkIcon(Icons.Outlined.FilterList, "Filters and options") { state.host.push { TaskOptions(state, plan) } }
        IconButton({
            if (state.finder.open) state.finder.close() else state.finder.open = true
        }, enabled = !state.host.busy) {
            if (searching) Box(Modifier.size(38.dp).background(MaterialTheme.colorScheme.primary, CircleShape),
                contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.Search, "Search tasks", Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onPrimary)
            } else Icon(Icons.Outlined.Search, if (state.view == "goals") "Search goals" else "Search tasks", Modifier.size(22.dp))
        }
        if (plan.canWrite && (state.view != "goals" || plan.hasGoals)) {
            val goal = state.view == "goals"
            val list = state.view == "lists" && plan.supportsListsEdit()
            WorkIcon(Icons.Outlined.Add, if (goal) "New goal" else if (list) "New list" else "New task", tag = "tasks.new") {
                when {
                    goal -> state.editGoal()
                    list -> state.editList()
                    state.quick.text.isNotBlank() -> state.newTask(state.defaultForm(state.quick.parsed), state.quick)
                    else -> state.newTask()
                }
            }
        }
    }
}

private val taskWeekRangeFormat = DateTimeFormatter.ofPattern("MMM d")
private val taskWeekdayFormat = DateTimeFormatter.ofPattern("EEE")
private val taskTodayDateFormat = DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)

@Composable
private fun ColumnScope.TaskList(state: Planner, plan: PlanSnapshot) {
    val today = LocalDate.now()
    val query = state.finder.query.trim()
    val view = state.view
    val groups = remember(plan, query, view, state.filter, state.selectedDay, today) {
        plan.groups(view, query, state.filter, today, state.selectedDay)
    }
    val foundGoals = remember(plan, query) {
        if (query.isBlank()) emptyList() else plan.goals.filter { goalMatches(it, query, plan) }
    }
    val all = remember(groups) { groups.flatMap { it.tasks } }
    val waiting = remember(all, today) { all.filter { it.waiting(today) } }
    val tasksBySection = remember(plan) { plan.tasks.groupBy { it.str("section") } }
    val isToday = view == "today" && query.isBlank()
    val focused = isToday && state.waitingOnly && waiting.isNotEmpty()
    val shown = remember(focused, waiting, groups) {
        if (focused) listOf(TaskGroup("Waiting on you", waiting)) else groups
    }
    val showCapture = plan.canWrite && !state.selecting &&
        view !in setOf("lists", "ideas", "bots", "logbook") && (!view.startsWith("list:") || plan.section(view.removePrefix("list:")) != null)
    val progress = isToday && all.isNotEmpty() && !state.selecting
    val large = LocalDensity.current.fontScale >= 1.25f
    val counts: @Composable RowScope.() -> Unit = {
        val done = all.count { it.done }
        CircularProgressIndicator(progress = { done.toFloat() / all.size },
            modifier = Modifier.size(17.dp), strokeWidth = 2.dp, trackColor = MaterialTheme.colorScheme.outlineVariant)
        Text("$done of ${all.size} done",
            Modifier.padding(horizontal = 6.dp).testTag("tasks.today.progress"),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (waiting.isNotEmpty()) {
            VerticalDivider(Modifier.height(16.dp))
            Action(if (focused) "Show all" else "${waiting.size} waiting") { state.waitingOnly = !focused }
        }
    }
    if (!state.finder.open || state.selecting || view == "lists") BoxWithConstraints(Modifier.fillMaxWidth()) {
        val wrapped = large || maxWidth < 334.dp
        Column {
            TaskControls(state, plan) { if (progress && !wrapped) counts() }
            if (progress && wrapped) {
                Row(Modifier.fillMaxWidth().padding(start = 8.dp).horizontalScroll(rememberScrollState()).heightIn(min = 40.dp),
                    verticalAlignment = Alignment.CenterVertically, content = counts)
            }
        }
    }
    key(view, query, state.selectedDay, focused) {
        WorkList(Modifier.weight(1f).testTag("tasks.list").pullToSearch(!state.selecting && !state.finder.open) { state.finder.open = true },
            state = state.rootList()) {
            item {
                if (plan.raw.readOnly()) ScopeLine("Shared across Bots · Read-only")
                if (plan.raw.str("warning").isNotBlank()) NoticeBox(Notice(masked(plan.raw.str("warning")), true))
                if (state.filter.active) FilterSummary(state)
                if (view == "upcoming" && query.isBlank()) Upcoming(state, plan, today)
            }
            if (view == "lists" && query.isEmpty()) {
                item { if (plan.supportsListsEdit()) Action("New list") { state.editList() } }
                items(plan.sections, key = { list -> "section:${list.id}" }) { list ->
                    val tasks = tasksBySection[list.id].orEmpty()
                    WorkRow(list.str("name"), parts("${tasks.count { !it.done }} open", "${tasks.count { it.done }} done",
                        if (!list.optBoolean("today", true)) "Hidden from Today" else null), onClick = { state.show("list:${list.id}") },
                        trailing = {
                            if (plan.supportsListsEdit()) WorkIcon(Icons.Outlined.Edit, "Edit ${list.str("name")}") { state.editList(list) }
                        })
                }
                if (plan.sections.isEmpty()) item { EmptyGroup("No lists yet", "Use a list to group related tasks.") }
            } else if (view == "ideas" && query.isEmpty()) {
                item { Suggestions(state, plan) }
            } else {
                if (foundGoals.isNotEmpty()) {
                    item { Heading("Goals") }
                    items(foundGoals, key = { goal -> "goal:${goal.id}" }) { GoalRow(state, plan, it) }
                }
                if (view.startsWith("list:") && query.isBlank()) item {
                    val list = plan.section(view.removePrefix("list:"))
                    if (list == null) EmptyGroup("List removed", "The tasks are still available.", "All tasks") { state.show("all") }
                    else if (plan.supportsListsEdit()) Action("Edit list") { state.editList(list) }
                }
                val emptyToday = isToday && all.none { !it.done } && plan.tasks.isNotEmpty() && !state.filter.active &&
                    plan.offers.none { it.str("state") == "new" }
                if (emptyToday) item {
                    EmptyGroup("You’re all caught up", "There’s nothing else due today.", "View tomorrow") {
                        state.show("upcoming")
                        state.selectedDay = today.plusDays(1)
                    }
                }
                if (!emptyToday && shown.isEmpty() && foundGoals.isEmpty()) item {
                    val filtered = query.isNotBlank() || state.filter.active
                    EmptyGroup(if (filtered) "No matching tasks" else if (view == "logbook") "No completed tasks" else "No tasks here",
                        if (filtered) "Try another search or remove a filter." else if (plan.canWrite)
                            "Add a task or choose another view." else "Choose another task view.")
                }
                val firstMatch = if (query.isNotBlank() && foundGoals.isEmpty() && !state.selecting) all.firstOrNull()?.id else null
                shown.forEach { group -> taskGroup(state, plan, group, firstMatch) }
                if (isToday && !focused && !state.selecting) {
                    val goals = plan.goals.filter { it.status == "active" }
                    val proposals = plan.offers.count { it.str("state") == "new" && !it.optBoolean("held") }
                    if (proposals > 0) item {
                        Action(if (proposals == 1) "Review 1 proposal" else "Review $proposals proposals") { state.show("ideas") }
                    }
                    if (goals.isNotEmpty()) item { GoalShelf(state, plan, goals) }
                }
            }
        }
    }
    if (!state.selecting) WorkField(ActionPage.TASKS, state.finder, "Search tasks and goals", showCapture, first = {
        if (foundGoals.isNotEmpty()) state.openGoal(foundGoals.first().id)
        else all.firstOrNull()?.let { state.openTask(it.id) }
    }) { TaskQuickEntry(state, plan) }
}

@Composable
internal fun ScopeLine(text: String, controls: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 8.dp).heightIn(min = 32.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge)
        controls()
    }
}

private fun LazyListScope.taskGroup(state: Planner, plan: PlanSnapshot, group: TaskGroup, firstMatch: String?) {
    if (group.name != "Today" || state.view != "today") item {
        Heading(when (group.name) {
            "Matching tasks" -> "To Do  ${group.tasks.size}"
            "Waiting on you" -> "Waiting on You  ${group.tasks.size}"
            else -> group.name
        })
    } else item { Spacer(Modifier.height(6.dp)) }
    itemsIndexed(group.tasks, key = { index, task ->
        val id = task.id
        if (id.isNotEmpty()) "${group.name}:$id" else "${group.name}:idx:$index"
    }) { index, task ->
        val separated = state.filter.sort == "Manual" && plan.canWrite && !state.selecting
        TaskRow(state, plan, task, selection = state.selecting, first = separated || index == 0, highlighted = task.id == firstMatch,
            last = separated || index == group.tasks.lastIndex, dayImplicit = state.view == "today" && group.name == "Today")
        if (state.filter.sort == "Manual" && !task.done && group.tasks.size > 1 && plan.canWrite && !state.selecting) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                fun move(direction: Int) {
                    val adjacent = group.tasks[index + direction].position
                    val beyond = group.tasks.getOrNull(index + 2 * direction)?.position
                    val position = if (beyond == null) adjacent + direction else (beyond + adjacent) / 2
                    if (position == adjacent || position == beyond || position == 0.0) {
                        state.host.problem("These tasks have the same position. Refresh the list before reordering.")
                    } else state.patch(task, obj("position" to position), "Task moved.")
                }
                WorkIcon(Icons.Outlined.ArrowUpward, "Move ${task.title} up", index > 0) { move(-1) }
                WorkIcon(Icons.Outlined.ArrowDownward, "Move ${task.title} down", index < group.tasks.lastIndex) { move(1) }
            }
        }
    }
    if (group.more > 0) item {
        Action("${group.more} more in ${plan.section(group.list)?.str("name")}") { state.show("list:${group.list}") }
    }
}

@Composable
internal fun TaskRow(
    state: Planner, plan: PlanSnapshot, task: JSONObject, selection: Boolean = false,
    first: Boolean = true, last: Boolean = true, dayImplicit: Boolean = false, highlighted: Boolean = false,
) {
    val colors = MaterialTheme.colorScheme
    val bot = task.str("bot")
    val name = LocalBotPortraits.current[bot]?.name ?: bot.ifBlank { "Bot" }
    val who = when (task.str("who")) {
        "bot" -> name
        "together" -> "With $name"
        else -> ""
    }
    val steps = task.rows("steps")
    val checked = steps.count { it.optBoolean("done") }
    val progress = if (steps.isEmpty()) "" else "$checked/${steps.size}"
    val waiting = task.waiting()
    val hasPortrait = who.isNotBlank() && bot in LocalBotPortraits.current && !task.done
    val status = task.taskLine(who.isNotBlank(), state.view.startsWith("bot"))
    val due = task.str("due")
    val date = if (task.done) dayOf(task.str("done_at"))?.let { localDay(it) }.orEmpty()
        else overviewDate(due, dayImplicit = dayImplicit)
    val dateColor = if (!task.done && dayOf(due)?.let { !it.isAfter(LocalDate.now()) } == true)
        colors.error else colors.onSurfaceVariant
    val context = if (task.done) "" else parts(if (due.isBlank() && task.str("starts").isNotBlank())
        "Starts ${dateLabel(task.str("starts"))}" else null, task.str("repeat").human(),
        plan.section(task.str("section"))?.str("name"))
    val subtitle = parts(who.takeIf { !hasPortrait && !task.done }, status, context)
    val detailStyle = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 17.sp, letterSpacing = 0.sp)
    val stepsDescription = "$checked of ${steps.size} steps completed"
    @Composable fun StepCount() {
        Row(Modifier.semantics(mergeDescendants = true) { contentDescription = stepsDescription },
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Checklist, null, Modifier.padding(end = 3.dp).size(14.dp),
                tint = colors.onSurfaceVariant)
            Text(progress, color = colors.onSurfaceVariant, style = detailStyle)
        }
    }
    fun select() {
        state.selected = if (task.id in state.selected) state.selected - task.id else state.selected + task.id
    }
    OverviewItem(first, last, 54.dp, { if (selection) select() else state.openTask(task.id) },
        Modifier.testTag("task-row-${task.id}"), highlighted = highlighted) {
        Row(Modifier.fillMaxWidth().heightIn(min = 55.dp).padding(start = 5.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (selection) Checkbox(task.id in state.selected, { select() }, Modifier.semantics {
                contentDescription = "Select ${task.title}"
            }) else CompositionLocalProvider(LocalContentColor provides if (task.done) colors.primary else colors.onSurfaceVariant) {
                WorkIcon(if (task.done) Icons.Outlined.CheckCircle else Icons.Outlined.RadioButtonUnchecked,
                    if (task.done) "Reopen ${task.title}" else "Complete ${task.title}", plan.canWrite && task.rev >= 0) {
                    state.toggle(task)
                }
            }
            Column(Modifier.weight(1f).padding(vertical = 11.dp, horizontal = 2.dp)) {
                val inline = date.length <= 12 && LocalDensity.current.fontScale < 1.25f
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    val priority = task.optInt("priority")
                    if (!task.done && priority in 1..3) Icon(
                        if (priority == 1) Icons.Filled.Flag else Icons.Outlined.Flag, "${priorities[priority]} priority",
                        Modifier.padding(end = 3.dp).size(14.dp), tint = colors.onSurfaceVariant)
                    Text(task.title, Modifier.weight(1f), fontSize = 17.sp, lineHeight = 22.sp,
                        maxLines = 3, overflow = TextOverflow.Ellipsis,
                        color = if (task.done) colors.onSurfaceVariant else colors.onSurface)
                    if (inline && date.isNotBlank()) Text(date, Modifier.padding(start = 7.dp, end = 8.dp),
                        style = detailStyle, color = dateColor)
                    else if (inline && progress.isNotEmpty()) Box(Modifier.padding(horizontal = 6.dp)) { StepCount() }
                }
                if (!inline && date.isNotBlank()) Text(date, style = detailStyle, color = dateColor)
                if (subtitle.isNotEmpty() || progress.isNotBlank() && (date.isNotEmpty() || !inline))
                    Row(Modifier.padding(top = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (hasPortrait) Row(Modifier.semantics { contentDescription = who }) { MiniPortrait(bot) }
                        if (subtitle.isNotEmpty()) Text(subtitle, Modifier.weight(1f, fill = false),
                            maxLines = if (inline) 1 else 3, overflow = TextOverflow.Ellipsis,
                            style = detailStyle, color = colors.onSurfaceVariant)
                        if (progress.isNotEmpty() && (date.isNotEmpty() || !inline)) {
                            if (subtitle.isNotEmpty()) Spacer(Modifier.width(7.dp))
                            StepCount()
                        }
                    }
            }
            if (waiting && !selection) CompositionLocalProvider(LocalContentColor provides colors.primary) {
                WorkIcon(Icons.AutoMirrored.Outlined.Reply, "Reply about ${task.title}") { state.draftTask(task) }
            }
        }
    }
}

@Composable
private fun Upcoming(state: Planner, plan: PlanSnapshot, today: LocalDate) {
    val start = today.plusWeeks(state.week.toLong())
    val counts = remember(plan, state.filter, today) {
        plan.tasks.filter(state.filter::matches).mapNotNull { it.planDay(today) }.groupingBy { it }.eachCount()
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        WorkIcon(Icons.Outlined.ChevronLeft, "Previous week", state.week > 0) {
            state.week--
            state.selectedDay = null
        }
        Text("${start.format(taskWeekRangeFormat)} – ${start.plusDays(6).format(taskWeekRangeFormat)}",
            Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        Action("All dates") { state.week = 0; state.selectedDay = null }
        WorkIcon(Icons.Outlined.ChevronRight, "Next week") { state.week++; state.selectedDay = null }
    }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (n in 0L..6L) {
            val day = start.plusDays(n)
            val count = counts[day] ?: 0
            FilterChip(selected = state.selectedDay == day, onClick = { state.selectedDay = day.takeUnless { it == state.selectedDay } },
                label = {
                    Column(Modifier.padding(vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(day.format(taskWeekdayFormat))
                        Text(day.dayOfMonth.toString(), fontWeight = FontWeight.SemiBold)
                        Text(count.toString(), style = MaterialTheme.typography.labelSmall)
                    }
                }, modifier = Modifier.testTag("tasks.week.$day").semantics { contentDescription = "${localDay(day)}, $count tasks" })
        }
    }
}

@Composable
private fun TaskQuickEntry(state: Planner, plan: PlanSnapshot) {
    val input = state.quick
    val parsed = remember(input) { input.parsed }
    val form = state.defaultForm(parsed)
    val title = when {
        state.view.startsWith("list:") -> "Add to " + plan.section(state.view.removePrefix("list:"))?.str("name")
        state.view == "today" -> "Add task for " + LocalDate.now().format(taskTodayDateFormat)
        else -> "Add a task"
    }
    fun save() {
        val reason = form.validate()
        if (reason != null) {
            state.host.problem(reason)
            return
        }
        if (form.repeatRule.isNotBlank() && form.repeatRule !in plan.repeats) {
            state.host.problem("This repeat rule isn’t supported here. Keep the words or change the date.")
            return
        }
        val body = form.wire(plan)
        state.host.submit({ state.repository.save(PlanKind.TASK, null, body) },
            { state.host.problem("Check Tasks before trying again. Your draft is still here. ${it.workReason()}") }) {
            state.created(it.item, input)
        }
    }
    QuickEntry(title, input.text, { state.quick = input.update(it) }, "Save task", "tasks.capture", direct = true,
        submit = ::save, details = { state.newTask(form, input.takeIf { it.text.isNotBlank() }) }) {
        if (input.text.isNotBlank()) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                MenuButton(if (parsed.day == null) "Due date" else parts(localDay(parsed.day), parsed.time?.let(::clockLabel)),
                    tag = "tasks.capture.chip.due") { close ->
                    listOf(0L, 1L, 7L).forEach { days ->
                        val date = LocalDate.now().plusDays(days)
                        MenuChoice(if (days == 7L) "Next week" else localDay(date), date == parsed.day) {
                            close()
                            state.quick = TaskCapture(parsed.title, chosen = parsed.copy(day = date))
                        }
                    }
                    MenuChoice("Keep words in title") { close(); state.quick = input.copy(literal = true, chosen = null) }
                    MenuChoice("Choose date and time…") { close(); state.newTask(form, input) }
                }
                if (plan.repeats.isNotEmpty()) MenuButton(parsed.repeatRule.human().ifBlank { "Repeat" }, tag = "tasks.capture.chip.repeat") { close ->
                    (listOf("") + plan.repeats).forEach { rule ->
                        MenuChoice(rule.human().ifBlank { "Don’t repeat" }, rule == parsed.repeatRule) {
                            close()
                            state.quick = TaskCapture(parsed.title, chosen = parsed.copy(repeatRule = rule,
                                day = parsed.day ?: if (rule.isBlank()) null else LocalDate.now()))
                        }
                    }
                }
                Action("Task details") { state.newTask(form, input) }
            }
        }
    }
}

@Composable
private fun FilterSummary(state: Planner) {
    val f = state.filter
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (f.owner.isNotEmpty()) InputChip(selected = true, onClick = { state.filter = f.copy(owner = "") },
            label = { Text(if (f.owner == "@me") "My tasks" else f.owner) }, trailingIcon = { Icon(Icons.Outlined.Close, "Clear owner") })
        if (f.priority >= 0) InputChip(selected = true, onClick = { state.filter = f.copy(priority = -1) },
            label = { Text(priorities[f.priority]) }, trailingIcon = { Icon(Icons.Outlined.Close, "Clear priority") })
        if (f.tag.isNotEmpty()) InputChip(selected = true, onClick = { state.filter = f.copy(tag = "") },
            label = { Text("#${f.tag}") }, trailingIcon = { Icon(Icons.Outlined.Close, "Clear tag") })
        if (f.sort != "Default") InputChip(selected = true, onClick = { state.filter = f.copy(sort = "Default") },
            label = { Text(f.sort) }, trailingIcon = { Icon(Icons.Outlined.Close, "Clear sort") })
    }
}

@Composable
private fun TaskOptions(state: Planner, plan: PlanSnapshot) {
    val host = state.host
    val list = state.view == "lists"
    val filters = state.view !in setOf("lists", "goals", "ideas")
    Column {
        DetailTop(if (list) "List options" else "Filters and options") { Action("Done") { host.pop() } }
        FormContent {
            if (filters) {
                val f = state.filter
                WorkGroup {
                    Choice("Sort by", f.sort, taskSorts.map { it to it }) { state.filter = f.copy(sort = it) }
                    Choice("Owner", f.owner, listOf("" to "Everyone", "@me" to "Me and shared tasks") +
                        host.client.profiles.map { it to it }) { state.filter = f.copy(owner = it) }
                    if (plan.hasFields) {
                        Choice("Priority", f.priority.toString(), listOf("-1" to "All priorities") +
                            priorities.mapIndexed { index, label -> index.toString() to label }) {
                            state.filter = f.copy(priority = it.toInt())
                        }
                        val tags = plan.tasks.flatMap { it.strings("tags") }.distinct().sorted()
                        if (tags.isNotEmpty()) Choice("Tag", f.tag, listOf("" to "All tags") + tags.map { it to it }) {
                            state.filter = f.copy(tag = it)
                        }
                    }
                    Action("Clear filters and sort", f.active) { state.filter = TaskFilter() }
                }
                if (plan.canWrite) Action("Select tasks") {
                    host.pop()
                    state.selecting = true
                }
            }
            if (state.view == "goals") Choice("Goal status", state.goalFilter, goalFilters) { state.goalFilter = it }
            if (!state.goalsOnly && plan.canWrite && !host.client.readOnly) Action("Import reminders") {
                val destination = state.defaultForm().section
                host.push {
                    val current = com.hqbot.android.reminders.LocalReminderVisit.current
                    CompositionLocalProvider(com.hqbot.android.reminders.LocalReminderSectionId provides destination) {
                        com.hqbot.android.reminders.ReminderImport(state.repository, state.load.data ?: plan,
                            host.client.demo, current = { current() && state.defaultForm().section == destination },
                            onImported = state::refresh, onClose = { host.pop() })
                    }
                }
            }
            if (plan.supportsListsEdit()) Action("New list") { host.pop(); state.editList() }
            if (!plan.raw.readOnly()) Action("Task settings") { host.pop(); host.push { TaskSettings(state, plan) } }
            if (filters) Hint("Filters and sorting apply to this view on this device.")
        }
    }
}

@Composable
private fun BatchTasks(state: Planner, plan: PlanSnapshot, tasks: List<JSONObject>) {
    val host = state.host
    var action by remember { mutableStateOf("Reschedule") }
    var day by remember { mutableStateOf<LocalDate?>(LocalDate.now()) }
    var list by remember { mutableStateOf("") }
    var priority by remember { mutableIntStateOf(0) }
    var goal by remember { mutableStateOf("") }
    var milestone by remember { mutableStateOf("") }
    val choices = buildList {
        add("Reschedule")
        if (plan.hasLists) add("Move to list")
        if (plan.hasFields) add("Priority")
        if (plan.hasGoals) add("Link to goal")
        add("Mark done")
        add("Reopen")
        add("Delete")
    }
    fun changes(t: JSONObject): JSONObject = when (action) {
        "Reschedule" -> obj("due" to dueWire(day, timeOf(t.str("due")))).apply {
            if (day == null) {
                if (plan.hasFields) put("alert", JSONObject.NULL)
                put("repeat", JSONObject.NULL)
            }
        }
        "Move to list" -> obj("section" to list.orNull())
        "Priority" -> obj("priority" to priority)
        "Link to goal" -> obj("goal" to goal.orNull(), "milestone" to milestone.orNull())
        "Mark done" -> obj("status" to "done")
        "Reopen" -> obj("status" to "open")
        else -> obj()
    }
    fun applyBatch() {
        val operations = tasks.filter { when (action) {
            "Mark done" -> !it.done
            "Reopen" -> it.done
            else -> true
        } }.map { it to changes(it) }
        val deleting = action == "Delete"
        host.ask("$action · ${operations.size} tasks?", if (deleting) "This permanently removes the selected shared tasks."
            else "Apply this change to the selected tasks across all Bots? If one change fails, the rest will wait.",
            if (deleting) "Delete tasks" else "Apply", deleting) {
            host.submit({
                val completed = mutableSetOf<String>()
                var failure: String? = null
                for ((t, body) in operations) {
                    try {
                        if (deleting) state.repository.remove(PlanKind.TASK, t) else state.repository.patch(t, body)
                        completed.add(t.id)
                    } catch (e: Exception) {
                        failure = e.workReason()
                        break
                    }
                }
                completed to failure
            }) { (done, error) ->
                host.pop()
                state.refresh()
                if (error == null) {
                    state.finishSelection()
                    host.info("Changed ${done.size} tasks.")
                } else {
                    state.selected = state.selected - done
                    host.problem("Changed ${done.size} of ${operations.size}. $error")
                }
            }
        }
    }
    WorkEditor("${tasks.size} tasks", "Review", false, tasks.isNotEmpty(), ::applyBatch) {
        Choice("Change", action, choices.map { it to it }) { action = it }
        when (action) {
            "Reschedule" -> {
                DayField("Due", day) { day = it }
                Hint(if (day == null) "Removing dates also clears reminders and repeats." else "Each task keeps its local time and reminder.")
            }
            "Move to list" -> Choice("List", list, listOf("" to "Inbox") + plan.sections.map { it.id to it.str("name") }) { list = it }
            "Priority" -> PriorityChoice(priority) { priority = it }
            "Link to goal" -> GoalChoice(plan, goal, milestone) { g, m -> goal = g; milestone = m }
        }
        Heading("Selected")
        tasks.forEach { Text(it.title) }
    }
}
