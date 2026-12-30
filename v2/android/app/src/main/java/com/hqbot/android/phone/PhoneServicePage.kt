@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package com.hqbot.android.phone

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.hqbot.android.calls.CallGroup
import com.hqbot.android.calls.CallHeading
import com.hqbot.android.calls.CallLink
import com.hqbot.android.calls.CallNote
import com.hqbot.android.calls.CallOwner
import com.hqbot.android.calls.CallSwitch
import com.hqbot.android.calls.PhonePlan
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal class PhonePrompt(
    val title: String,
    val detail: String,
    val confirm: String,
    val dismiss: String = "Cancel",
    val action: () -> Unit
)

internal class PhonePageHost(
    val model: PhoneServiceModel,
    val owner: CallOwner,
    val botName: String,
    initial: PhoneEntry,
    private val scope: CoroutineScope,
    val present: () -> Boolean,
    private val close: () -> Unit,
    val openChat: (CallOwner) -> Unit,
    val add: (suspend (PhoneDraft) -> Boolean)?
) {
    private val parents = mutableListOf<PhoneEntry>()
    var page by mutableStateOf(initial)
        private set
    var review by mutableStateOf<PhoneConfirmation?>(null)
    var prompt by mutableStateOf<PhonePrompt?>(null)
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf("")
    var notice by mutableStateOf("")
    var callDraft by mutableStateOf(initialProposal(initial))
    var setupDraft by mutableStateOf<SetupDraft?>(null)
    var setupOriginal by mutableStateOf<SetupDraft?>(null)
    var search by mutableStateOf("")
    var monitorAttempt by mutableIntStateOf(0)

    private fun initialProposal(entry: PhoneEntry): PhoneProposal {
        val incoming = (entry as? PhoneEntry.NewCall)?.takeIf { it.origin == owner }?.proposal
        return incoming ?: if (owner.demo) studioProposal else PhoneProposal(PhonePlan("", "", "", false))
    }

    fun open(next: PhoneEntry, replace: Boolean = false) {
        if ((busy && !replace) || (next is PhoneEntry.NewCall && next.origin != owner)) return
        if (!replace) parents.add(page)
        if (next is PhoneEntry.NewCall) callDraft = initialProposal(next)
        page = next
        error = ""
        notice = ""
    }

    fun dismissReview() {
        review?.let { model.discard(owner, it.token) }
        review = null
    }

    fun leave() {
        if (prompt != null) { prompt = null; return }
        if (busy) return
        if (review != null) { dismissReview(); return }
        if (page == PhoneEntry.Setup && setupDraft != setupOriginal) {
            prompt = PhonePrompt("Discard phone setup edits?", "The saved setup won’t change.",
                "Discard edits", "Keep editing") {
                setupDraft = null
                setupOriginal = null
                pop()
            }
        } else pop()
    }

    fun pop() {
        error = ""
        notice = ""
        if (parents.isEmpty()) close() else page = parents.removeAt(parents.lastIndex)
    }

    fun work(fallback: String = "Phone request unconfirmed. Check the provider before continuing.",
        block: suspend () -> Unit) {
        if (busy || !present()) return
        busy = true
        error = ""
        notice = ""
        scope.launch {
            try {
                if (present()) block()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (problem: PhoneProblem) {
                error = problem.notice
            } catch (_: Exception) {
                error = fallback
            } finally {
                busy = false
            }
        }
    }

    fun confirm(ticket: PhoneConfirmation, recordingConsent: Boolean, acceptRates: Boolean) {
        if (review != ticket || busy || !present() || !ticket.enabled) return
        review = null
        work {
            if (page == PhoneEntry.Setup) {
                model.applySetup(owner, ticket.token, acceptRates)
                setupDraft = null
                setupOriginal = null
                notice = "Phone setup verified. No call was placed."
            } else {
                val call = model.placeCall(owner, ticket.token, recordingConsent, acceptRates)
                open(PhoneEntry.Detail(call.id), replace = true)
            }
        }
    }
}

@Composable
internal fun PhoneServicePage(
    model: PhoneServiceModel,
    owner: CallOwner,
    onBack: () -> Unit,
    onOpenChat: (CallOwner) -> Unit,
    onAddToDraft: (suspend (PhoneDraft) -> Boolean)? = null,
    entry: PhoneEntry = PhoneEntry.Home,
    botName: String = owner.profile,
    modifier: Modifier = Modifier
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val view = LocalView.current
    val close by rememberUpdatedState(onBack)
    val open by rememberUpdatedState(onOpenChat)
    val add by rememberUpdatedState(onAddToDraft)
    key(owner, model, entry, lifecycle, view, botName, onAddToDraft != null) {
        val scope = rememberCoroutineScope()
        var confirmedPrompt by remember { mutableStateOf<PhonePrompt?>(null) }
        val ui = remember {
            val insert: suspend (PhoneDraft) -> Boolean = { draft -> add?.invoke(draft) == true }
            PhonePageHost(model, owner, botName, entry, scope,
                { lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && view.hasWindowFocus() },
                { close() }, { open(it) },
                if (onAddToDraft == null) null else insert)
        }
        // Dismiss the modal before returning focus to the owner window for the user’s action.
        LaunchedEffect(confirmedPrompt) {
            val action = confirmedPrompt ?: return@LaunchedEffect
            // Dialog removal and activity focus are acknowledged on different frames.
            // Never run a delayed confirmation across a pause or a changed conversation.
            withFrameNanos { }
            val ready = kotlinx.coroutines.withTimeoutOrNull(1600L) {
                while (confirmedPrompt === action && !ui.present()) delay(24)
                confirmedPrompt === action && ui.present()
            } == true
            if (confirmedPrompt === action) {
                confirmedPrompt = null
                if (ready && ui.present()) action.action() else ui.error = "Return to this window and review the action again."
            }
        }
        val revision by model.changes.collectAsStateWithLifecycle()
        val snapshot = key(revision) { model.view(owner) }
        val review = ui.review
        val title = review?.title ?: when (val page = ui.page) {
            PhoneEntry.Home -> "Phone calls"
            PhoneEntry.Setup -> "Phone setup"
            PhoneEntry.History -> "Call history"
            is PhoneEntry.NewCall -> if (page.proposal != null) "Proposed call" else "New phone call"
            is PhoneEntry.Detail -> "Phone call"
        }
        val windowFocused = LocalWindowInfo.current.isWindowFocused
        LaunchedEffect(model, windowFocused) {
            if (windowFocused) model.notifyAccessChanged()
        }
        DisposableEffect(ui, lifecycle) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) {
                    model.notifyAccessChanged()
                } else if (event == Lifecycle.Event.ON_PAUSE) {
                    confirmedPrompt = null
                    ui.dismissReview()
                    ui.prompt = null
                }
            }
            lifecycle.addObserver(observer)
            onDispose {
                lifecycle.removeObserver(observer)
                ui.dismissReview()
            }
        }
        LaunchedEffect(ui, ui.monitorAttempt) {
            if (model.accountId != owner.account || model.demo != owner.demo) return@LaunchedEffect
            try {
                lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { model.monitor() }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                ui.error = STORAGE_ERROR
            }
        }
        LaunchedEffect(review, snapshot?.writable) {
            if (review != null) {
                if (snapshot?.writable == true) delay((review.expires - System.currentTimeMillis()).coerceAtLeast(0))
                if (ui.review == review) {
                    ui.dismissReview()
                    ui.error = EXPIRED
                }
            }
        }
        BackHandler { ui.leave() }
        val backFocus = remember { FocusRequester() }
        LaunchedEffect(ui.page, review) {
            if (review != null) backFocus.requestFocus()
        }
        Box(modifier.fillMaxSize().imePadding().onPreviewKeyEvent {
            if (it.type == KeyEventType.KeyDown && it.key == Key.Escape) {
                ui.leave()
                true
            } else false
        }, contentAlignment = Alignment.TopCenter) {
            Column(Modifier.widthIn(max = 680.dp).fillMaxSize().padding(horizontal = 16.dp)
                .semantics { paneTitle = title }.testTag("phone.page")) {
                Row(Modifier.fillMaxWidth().heightIn(min = 60.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = ui::leave, enabled = !ui.busy, modifier = Modifier.focusRequester(backFocus)) {
                        Icon(Icons.AutoMirrored.Outlined.ArrowBack,
                            if (review == null) "Back" else "Back to edit")
                    }
                    Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                        Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 2,
                            overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                        Text(ui.botName + if (owner.demo) " · Offline demo" else "",
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                            overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                HorizontalDivider()
                val page = ui.page
                val item = if (page is PhoneEntry.Detail) snapshot?.history?.find { it.call.id == page.id } else null
                if (snapshot != null && item != null && item.call.active && item.call.owner == owner &&
                    item.call.state in setOf("ringing", "talking")) {
                    PhoneLivePanel(ui, snapshot, item)
                } else key(page, review?.token) {
                    val scrolling = rememberScrollState()
                    LaunchedEffect(ui.error, ui.notice) {
                        if (ui.error.isNotBlank() || ui.notice.isNotBlank()) scrolling.scrollTo(0)
                    }
                    Column(Modifier.fillMaxSize().verticalScroll(scrolling).padding(vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        PhoneFeedback(ui, snapshot)
                        when {
                            snapshot == null -> CallNote(ORIGINAL_CHAT, error = true)
                            !snapshot.loaded -> {
                                if (ui.error.isBlank()) CallNote("Opening private phone storage…", live = true)
                                else OutlinedButton(onClick = { ui.error = ""; ui.monitorAttempt++ }) { Text("Try again") }
                            }
                            review != null -> PhoneReviewPage(ui, review, snapshot)
                            page == PhoneEntry.Home -> PhoneHome(ui, snapshot)
                            page == PhoneEntry.Setup -> PhoneSettings(ui, snapshot)
                            page == PhoneEntry.History -> PhoneHistory(ui, snapshot)
                            page is PhoneEntry.NewCall -> PhoneEditor(ui, snapshot, page)
                            item != null -> PhoneDetails(ui, snapshot, item)
                            else -> CallNote("This call is no longer in this Bot’s local history.")
                        }
                    }
                }
            }
        }
        ui.prompt?.let { prompt ->
            var settled by remember(prompt) { mutableStateOf(false) }
            LaunchedEffect(prompt) {
                delay(350)
                settled = true
            }
            AlertDialog(onDismissRequest = { ui.prompt = null }, title = { Text(prompt.title) },
                text = { Text(prompt.detail, modifier = Modifier.verticalScroll(rememberScrollState())) },
                dismissButton = {
                    TextButton(onClick = { ui.prompt = null }) { Text(prompt.dismiss) }
                },
                confirmButton = {
                    TextButton(enabled = !ui.busy && settled, onClick = {
                        if (settled && ui.prompt === prompt && !ui.busy) {
                            ui.prompt = null
                            confirmedPrompt = prompt
                        }
                    }) { Text(prompt.confirm, color = MaterialTheme.colorScheme.error) }
                }, properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn))
        }
    }
}

@Composable
internal fun PhoneFeedback(ui: PhonePageHost, state: PhoneView?) {
    if (ui.owner.demo) CallNote("Fictional studio · No network, recording, charges or messages.")
    if (ui.busy) CallNote("Checking phone details…", live = true)
    if (ui.error.isNotBlank()) CallNote(ui.error, error = true, live = true)
    if (ui.notice.isNotBlank()) CallNote(ui.notice, live = true)
    if (state == null) return
    if (state.needsSave) {
        CallNote(SAVE_ERROR, error = true, live = true)
        OutlinedButton(onClick = { ui.work { ui.model.saveAgain(ui.owner) } }, enabled = !ui.busy) {
            Text("Save again")
        }
    }
    if (state.interrupted && !ui.busy) CallNote(
        "Setup wasn’t confirmed. Check samplehost for partial changes and review the setup again before calling.", error = true)
    if (state.activeElsewhere) CallNote("Another Bot on this account has an active call. Return to that Bot to finish it.")
    if (!state.writable) CallNote("Phone settings and guidance are read-only. You can still end an active call.")
}

@Composable
internal fun PhoneSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    CallGroup {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            CallHeading(title)
            content()
        }
    }
}

@Composable
private fun PhoneHome(ui: PhonePageHost, state: PhoneView) {
    val saved = state.setup
    state.active?.let { PhoneRow(it) { ui.open(PhoneEntry.Detail(it.call.id)) } }
    CallGroup {
        if (ui.owner.valid && state.active == null && !state.activeElsewhere) {
            CallLink(Icons.Outlined.Call, if (ui.owner.demo) "Review studio call" else "New phone call",
                if (state.ready) "Review a number and purpose in this chat." else "Set up a caller number before dialing.") {
                ui.open(PhoneEntry.NewCall(ui.owner, if (ui.owner.demo) studioProposal else null))
            }
            HorizontalDivider()
        }
        CallLink(Icons.Outlined.Settings, "Phone setup", when {
            saved != null -> "${saved.from} · ${saved.assistantName} · Recording ${if (saved.recording) "on" else "off"}"
            state.connected -> "Choose a number, connection and assistant."
            else -> "Connect samplehost on this device."
        }) { ui.open(PhoneEntry.Setup) }
        HorizontalDivider()
        CallLink(Icons.Outlined.History, "Call history", "${state.history.size} on this device for ${ui.botName}") {
            ui.open(PhoneEntry.History)
        }
    }
    CallNote("Your phone setup is shared by Bots on this account. Calls and drafts stay with their original chats.")
    if (!ui.owner.valid) CallNote("Open a saved chat to start a phone call.")
}

@Composable
private fun PhoneReviewPage(ui: PhonePageHost, ticket: PhoneConfirmation, state: PhoneView) {
    var acceptRates by remember(ticket) { mutableStateOf(false) }
    var consent by remember(ticket) { mutableStateOf(false) }
    var settled by remember(ticket) { mutableStateOf(false) }
    LaunchedEffect(ticket) {
        delay(350)
        settled = true
    }
    PhoneSection(if (ui.page == PhoneEntry.Setup) "Changes and cost" else "Recipient and cost") {
        ticket.details.forEach { Text(it, style = MaterialTheme.typography.bodyLarge) }
    }
    if (ticket.providerRates) CallSwitch("I checked my samplehost rates and accept the charges for this request", acceptRates) {
        acceptRates = it
    }
    if (ticket.recording) CallSwitch("I have permission to record this call", consent) { consent = it }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = ui::dismissReview, enabled = !ui.busy, modifier = Modifier.heightIn(min = 48.dp)) {
            Text("Back to edit")
        }
        Button(onClick = { ui.confirm(ticket, consent, acceptRates) }, modifier = Modifier.heightIn(min = 48.dp).testTag("phone.confirm"),
            enabled = settled && ticket.enabled && (!ticket.providerRates || acceptRates) && (!ticket.recording || consent) && !ui.busy && state.canConfigure) {
            Text(ticket.button)
        }
    }
    if (ui.page is PhoneEntry.NewCall) {
        TextButton(enabled = !ui.busy, onClick = { ui.dismissReview(); ui.pop() }) {
            Text(if ((ui.page as? PhoneEntry.NewCall)?.proposal != null) "Decline proposal" else "Cancel call")
        }
    }
}
