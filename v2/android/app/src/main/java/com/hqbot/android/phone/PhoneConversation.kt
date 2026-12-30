@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.hqbot.android.phone

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.hqbot.android.calls.CallGroup
import com.hqbot.android.calls.CallHeading
import com.hqbot.android.calls.CallLink
import com.hqbot.android.calls.CallNote
import com.hqbot.android.calls.CallOwner
import com.hqbot.android.calls.CallPhoneTransport
import com.hqbot.android.calls.CallSupervision
import com.hqbot.android.calls.CallSwitch
import com.hqbot.android.calls.PhoneCall
import com.hqbot.android.calls.PhoneReceipt
import com.hqbot.android.calls.PhoneResult
import com.hqbot.android.calls.callDate

/** Place only under a completed public assistant message, never on an external deep link. */
@Composable
internal fun PhoneProposalCard(owner: CallOwner, link: String, onOpen: (PhoneEntry) -> Unit, from: String = "") {
    if (!owner.valid) return
    val proposal = remember(link, from) { phoneProposalLink(link, from) } ?: return
    val plan = proposal.plan
    CallGroup {
        CallLink(Icons.Outlined.Call, "Review call · ${plan.to}",
            listOf(plan.name, plan.purpose).filter { it.isNotEmpty() }.joinToString(" · ")) {
            onOpen(PhoneEntry.NewCall(owner, proposal))
        }
    }
}

/** Local result cards are keyed by call, not by deliveries. Recomposition has no chat side effects. */
@Composable
internal fun PhoneChatCards(model: PhoneServiceModel, owner: CallOwner, onOpen: (PhoneEntry) -> Unit) {
    if (!owner.valid) return
    val windowFocused = LocalWindowInfo.current.isWindowFocused
    LaunchedEffect(model, windowFocused) {
        if (windowFocused) model.notifyAccessChanged()
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(model, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) model.notifyAccessChanged()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val version by model.changes.collectAsStateWithLifecycle()
    val state = key(version) { model.view(owner) } ?: return
    val rows = state.history.filter { it.call.owner == owner && (it.call.active || it.status != DraftStatus.Added) }
    if (rows.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        rows.take(3).forEach { row ->
            key(row.call.id) {
                val label = when {
                    row.call.question != null -> "Call needs you"
                    row.call.active -> row.call.label
                    row.status == DraftStatus.Unconfirmed -> "Check draft"
                    else -> "Review call result"
                }
                CallGroup {
                    CallLink(Icons.Outlined.PhoneInTalk, label,
                        listOf(row.call.plan.name, row.call.plan.to, row.outcome).filter { it.isNotEmpty() }
                            .distinct().joinToString(" · ")) {
                        onOpen(PhoneEntry.Detail(row.call.id))
                    }
                }
            }
        }
        if (rows.size > 3) TextButton(onClick = { onOpen(PhoneEntry.History) }) { Text("All phone calls") }
    }
}

@Composable
internal fun PhoneEditor(ui: PhonePageHost, state: PhoneView, entry: PhoneEntry.NewCall) {
    if (entry.origin != ui.owner || !ui.owner.valid) {
        CallNote(ORIGINAL_CHAT, error = true)
        return
    }
    val draft = ui.callDraft
    val plan = draft.plan
    val enabled = !ui.busy && state.writable
    val saved = state.setup
    if (entry.proposal != null) {
        CallNote("This proposal hasn’t placed a call. Check who will answer and what the assistant should ask.")
    }
    if (ui.owner.demo) CallNote("The only demo destination is the fictional studio at $DEMO_TO.")
    PhoneSection("Recipient") {
        PhoneField("Phone number", plan.to, 64, enabled && !ui.owner.demo, keyboard = KeyboardType.Phone) {
            ui.callDraft = draft.copy(plan = plan.copy(to = it))
        }
        PhoneField("Recipient name (optional)", plan.name, 120, enabled) {
            ui.callDraft = draft.copy(plan = plan.copy(name = it))
        }
        CallSwitch("Call me", draft.callingOwner, "The assistant will speak to you as its owner.") {
            if (enabled) ui.callDraft = draft.copy(callingOwner = it)
        }
    }
    PhoneSection("What to say") {
        PhoneField("Call purpose", plan.purpose, 2000, enabled, lines = 3) {
            ui.callDraft = draft.copy(plan = plan.copy(purpose = it))
        }
        PhoneField("Opening line (optional)", draft.greeting, 360, enabled, lines = 2) {
            ui.callDraft = draft.copy(greeting = it)
        }
        CallNote("The AI introduction always comes first. Only the reviewed call details go to samplehost.")
        CallSwitch("Leave a voicemail", plan.voicemail, "Leave a brief message without private details.") {
            if (enabled) ui.callDraft = draft.copy(plan = plan.copy(voicemail = it))
        }
    }
    if (state.ready && saved != null) {
        CallNote("From ${saved.from} · ${saved.assistantName} · Recording ${if (saved.recording) "on" else "off"}")
    } else CallNote("Finish phone setup before you review a call.")
    state.active?.let { row -> PhoneRow(row) { ui.open(PhoneEntry.Detail(row.call.id)) } }
    Button(
        onClick = { ui.work { ui.review = ui.model.prepareCall(ui.owner, draft) } },
        enabled = !ui.busy && state.canConfigure && state.ready && plan.to.isNotBlank() && plan.purpose.isNotBlank(),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("phone.reviewCall")
    ) { Text("Review call") }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { ui.open(PhoneEntry.Setup) }, enabled = !ui.busy) { Text("Phone setup") }
        TextButton(onClick = ui::pop, enabled = !ui.busy) {
            Text(if (entry.proposal != null) "Decline proposal" else "Cancel")
        }
    }
}

@Composable
internal fun PhoneRow(row: PhoneHistoryItem, open: () -> Unit) {
    val call = row.call
    val label = listOf(call.plan.name, call.plan.to).filter { it.isNotBlank() }.joinToString(" · ")
    CallLink(if (call.active) Icons.Outlined.PhoneInTalk else Icons.Outlined.History, label,
        row.outcome + " · " + callDate(call.created) + (row.duration?.let { " · $it seconds" } ?: ""), open)
}

@Composable
internal fun PhoneHistory(ui: PhonePageHost, state: PhoneView) {
    val history = state.history
    val rows = history.filter { it.matches(ui.search) }
    if (history.isEmpty()) {
        CallNote("No phone calls for this Bot on this device. Calls you place from a saved chat will appear here.")
        return
    }
    PhoneField("Find a call", ui.search, 200) { ui.search = it }
    CallNote("Search names, numbers, purposes and summaries. Transcripts stay out of search.")
    if (rows.isEmpty()) CallNote("No calls match this search.")
    else CallGroup {
        rows.forEachIndexed { index, row ->
            key(row.call.id) {
                if (index > 0) HorizontalDivider()
                PhoneRow(row) { ui.open(PhoneEntry.Detail(row.call.id)) }
            }
        }
    }
    CallNote("This device keeps the most recent $MAX_CALLS calls for this account and up to $MAX_LINES recent lines or 96,000 characters per call.")
    val ended = history.filterNot { it.call.active }
    if (ended.isNotEmpty() && state.writable) {
        TextButton(onClick = {
            ui.prompt = PhonePrompt("Clear ended calls for ${ui.botName}?",
                "Remove ${ended.size} local calls and their transcripts, including calls outside this search. Active calls, chat messages and provider records stay in place.",
                "Clear history") {
                ui.work {
                    ui.model.deleteHistory(ui.owner, ended.map { it.call.id }.toSet())
                    ui.search = ""
                    ui.notice = "Local call history cleared."
                }
            }
        }, enabled = !ui.busy && !state.needsSave) { Text("Clear ended calls", color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun PhoneLivePanel(ui: PhonePageHost, state: PhoneView, item: PhoneHistoryItem) {
    val call = item.call
    val model = ui.model
    // Reuse the calls package's consent-aware guidance, answer choices and transcript.
    // Intercept only the local stop control so a second deliberate action confirms the exact leg.
    val transport = remember(ui, call.id) {
        object : CallPhoneTransport by model {
            // monitor() owns the reads on this page. A second polling loop would double provider traffic.
            // The model still checks the live provider immediately before every intervention.
            override suspend fun checkCall(owner: CallOwner, id: String): PhoneCall =
                model.history(owner).single { it.id == id }

            override suspend fun intervene(owner: CallOwner, id: String, text: String, questionId: String?): PhoneCall {
                val sent = model.intervene(owner, id, text, questionId)
                // The shared surface deliberately does no periodic reads for demo accounts.
                return if (owner.demo) model.checkCall(owner, id) else sent
            }

            override suspend fun hangUp(owner: CallOwner, id: String): PhoneCall {
                val current = model.history(owner).single { it.id == id && it.active && it.id == call.id }
                ui.prompt = PhonePrompt("End call to ${current.plan.to}?",
                    "End this phone call now. samplehost may still bill for time already used.",
                    "End call", "Keep call") {
                    ui.work("End unconfirmed. Check samplehost before taking another action.") {
                        model.hangUp(owner, id)
                    }
                }
                return current
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val bannerHeight = maxHeight * 0.38f
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxWidth().heightIn(max = bannerHeight).verticalScroll(rememberScrollState())
                .padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PhoneFeedback(ui, state)
                CallNote("From ${item.from} · ${item.assistant} · Reviewed cost ${item.cost}")
                if (item.detail.isNotBlank()) CallNote(item.detail, error = call.unconfirmed, live = true)
                if (item.guidanceUnconfirmed && !ui.busy) {
                    TextButton(onClick = {
                        ui.prompt = PhonePrompt("Have you checked the conversation?",
                            "The previous message will not be sent again. Refresh before sending any new guidance.",
                            "I checked") { ui.work { model.resolveGuidance(ui.owner, call.id) } }
                    }) { Text("Resolve unconfirmed guidance") }
                }
            }
            HorizontalDivider()
            Box(Modifier.weight(1f).fillMaxWidth()) {
                key(call.id, call.state, item.guidanceUnconfirmed) {
                    CallSupervision(ui.owner, null, transport, null, ui::leave,
                        writable = state.writable && !state.needsSave && !ui.busy)
                }
            }
        }
    }
    // The containing service page owns Back. One press returns to the invoking list or chat.
    BackHandler { ui.leave() }
}

@Composable
internal fun PhoneDetails(ui: PhonePageHost, state: PhoneView, row: PhoneHistoryItem) {
    val call = row.call
    val owner = call.owner
    val original = owner == ui.owner
    val writable = state.writable && !state.needsSave && !ui.busy
    PhoneSection(row.outcome) {
        if (call.plan.name.isNotBlank()) Text(call.plan.name)
        Text(call.plan.to)
        Text(call.plan.purpose)
        CallNote(callDate(call.created) + (row.duration?.let { " · $it seconds" } ?: ""))
        CallNote("From ${row.from} · ${row.assistant} · Recording ${if (row.recording) "on" else "off"}")
        CallNote("Reviewed cost · ${row.cost}")
        CallNote("Opening line · ${row.opening}")
        CallNote(if (call.plan.voicemail) "Voicemail was allowed." else "Hang up on voicemail.")
        if (row.detail.isNotBlank()) CallNote(row.detail, error = call.unconfirmed)
        if (row.summary.isNotBlank()) Text(row.summary)
        if (row.settling) CallNote("The provider may still update the transcript or outcome.")
    }
    if (!original) {
        CallNote("Continue from this call’s original chat to supervise it or review a draft.")
    }
    OutlinedButton(onClick = {
        if (ui.present() && ui.model.view(ui.owner)?.history?.any { it.call.owner == owner && it.call.id == call.id } == true) {
            ui.openChat(owner)
        }
    }, enabled = !ui.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text("Open original chat") }
    if (call.state == "uncertain" || call.state == "ending") {
        PhonePortal(ui)
        if (original && call.state == "uncertain") {
            TextButton(enabled = writable, onClick = {
                ui.prompt = PhonePrompt("Is the call to ${call.plan.to} over?",
                    "Check the samplehost portal first. This clears the hold on new calls without hanging up or dialing.",
                    "I verified the call ended") { ui.work { ui.model.resolveDial(owner, call.id) } }
            }) { Text("I checked the provider") }
        }
    }
    if (original && call.state !in setOf("uncertain", "dialing") && state.connected) {
        OutlinedButton(enabled = !ui.busy && !state.needsSave, onClick = {
            ui.work { ui.model.checkCall(owner, call.id) }
        }) { Text("Refresh call") }
    }
    if (call.lines.isNotEmpty()) {
        var expanded by remember(call.id) { mutableStateOf(false) }
        OutlinedButton(onClick = { expanded = !expanded }) {
            Text(if (expanded) "Hide transcript" else "Show transcript · ${call.lines.size} lines")
        }
        if (expanded) PhoneSection("Transcript") {
            SelectionContainer {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    call.lines.forEach { Text(it) }
                }
            }
        }
    }
    if (!call.active) {
        if (original && call.result != null) {
            CallHeading("Review result")
            when (row.status) {
                DraftStatus.Added -> CallNote("Added to the original draft. Nothing was sent automatically.")
                DraftStatus.Unconfirmed -> CallNote("Check the original draft. Insertion is unconfirmed and won’t repeat.", error = true)
                DraftStatus.Pending -> CallNote("The transcript is separate. You decide what to include.")
            }
            val result = checkNotNull(call.result)
            var include by remember(call.id, result) { mutableStateOf(false) }
            if (result.transcript.isNotBlank()) {
                CallSwitch("Include call transcript", include) { if (!ui.busy) include = it }
            }
            val preview = result.draftText(include)
            PhoneReceipt(result.copy(summary = preview, transcript = ""), null)
            val add = ui.add
            if (!ui.owner.demo && row.status == DraftStatus.Pending && add != null) {
                Button(enabled = writable, modifier = Modifier.heightIn(min = 48.dp), onClick = {
                    ui.work {
                        ui.model.addToDraft(owner, call.id, preview, add)
                        ui.notice = "Added to the original draft."
                    }
                }) { Text("Add to draft") }
            } else if (row.status == DraftStatus.Unconfirmed && !ui.busy) {
                TextButton(enabled = writable, onClick = {
                    ui.prompt = PhonePrompt("Did you find this result in the original draft?",
                        "Mark the call result as added on this device. This won’t change the draft or send anything.",
                        "Mark as added") { ui.work { ui.model.acknowledgeDraft(owner, call.id) } }
                }) { Text("I found the result in my draft") }
            }
            if (state.ready && state.canConfigure) {
                TextButton(enabled = !ui.busy, onClick = {
                    ui.open(PhoneEntry.NewCall(owner, row.proposal))
                }) { Text("Review another call") }
            }
        }
        TextButton(enabled = writable, onClick = {
            ui.prompt = PhonePrompt("Remove the call to ${call.plan.to}?",
                "Remove this local record and transcript from ${callDate(call.created)}. Chat, drafts and samplehost records stay in place.",
                "Remove call") {
                ui.work {
                    ui.model.deleteHistory(ui.owner, setOf(call.id))
                    ui.pop()
                }
            }
        }) { Text("Remove call", color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
internal fun PhoneSharedResultCard(result: PhoneResult) {
    var expanded by remember(result) { mutableStateOf(false) }
    CallGroup {
        CallLink(Icons.Outlined.PhoneInTalk, result.summary.lineSequence().first(),
            if (expanded) "Hide result" else "Review shared result") { expanded = !expanded }
        if (expanded) Column(Modifier.fillMaxWidth().padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            PhoneReceipt(result, null)
        }
    }
}
