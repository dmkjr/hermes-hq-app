package com.hqbot.android

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

internal enum class LinkState { STARTING, CONNECTING, ONLINE, OFFLINE, SIGN_IN }

internal val terminalClawErrors = setOf(
    "UNAUTHORIZED", "PAIRING_REQUIRED", "PROTOCOL_MISMATCH", "CERTIFICATE_MISMATCH",
    "INVALID_CREDENTIALS", "BOOTSTRAP_TOKEN_INVALID", "DEVICE_TOKEN_REQUIRED",
    "FORBIDDEN", "NO_AGENTS", "SAVE_FAILED", "INVALID_ADDRESS",
)
internal fun isTerminalError(e: Throwable): Boolean =
    e is GatewayError && (e.code == 401 || e.accessAddress != null) ||
        (e as? com.hqbot.android.claw.ClawException)?.code in terminalClawErrors ||
        com.hqbot.android.claw.isCertificateFailure(e)

internal class ReconnectState {
    var attempt = 0
        private set
    var terminalOffline = false
        private set

    fun onFailure(error: Throwable, allowAutoRetry: Boolean): Long? {
        if (isTerminalError(error)) {
            terminalOffline = true
            return null
        }
        if (terminalOffline || !allowAutoRetry) return null
        val delayMs = (1L shl attempt.coerceAtMost(5)) * 1_000L
        attempt++
        return delayMs
    }

    fun canAutoRetry(): Boolean = !terminalOffline
    fun onManualRetry() {
        terminalOffline = false
        attempt = 0
    }
    fun reset() {
        terminalOffline = false
        attempt = 0
    }
}

internal fun resolvePostRunning(
    posted: ChatSnapshot,
    latest: ChatSnapshot,
    receipt: Receipt,
    activeRunId: String? = null,
): Boolean {
    if (receipt.status != "terminal") return posted == latest || posted.running
    if (!activeRunId.isNullOrEmpty() && activeRunId != receipt.runId) return true
    return receipt.runId.isNotEmpty() &&
        posted.rows.any { it.role == "assistant" && it.partial && it.key != receipt.runId }
}

internal fun completedRunVisible(active: ChatSnapshot, next: ChatSnapshot, event: GatewayEvent): Bubble? {
    if (event.name !in setOf("message.complete", "turn.interrupted", "turn.error")) return null
    val run = event.payload.text("run_id")
    val row = if (run.isNotEmpty()) {
        next.rows.lastOrNull { it.role == "assistant" && !it.partial && it.key == run }
    } else {
        val rowId = event.payload.finalRowId()
        if (rowId != null) next.rows.lastOrNull { it.role == "assistant" && !it.partial && it.rowId == rowId }
        else {
            val candidate = next.rows.lastOrNull { it.role == "assistant" && !it.partial && !it.commentary }
            val previous = active.rows.lastOrNull { it.role == "assistant" && !it.partial && !it.commentary }
            if (candidate === previous) null else candidate
        }
    }
    return row?.takeIf { it.text.isNotBlank() || it.media.isNotEmpty() || it.comparisons.isNotEmpty() }
}

/** Lifecycle-independent serial writes prevent the last draft flush from being cancelled
 * along with its screen. A replacement model's startup reads join this same dispatcher. */
internal val storeDispatcher = Dispatchers.IO.limitedParallelism(1)
/** Dedicated single-threaded dispatcher for OpenClaw credential rotation off attachment chunk I/O. */
internal val authStoreDispatcher = Dispatchers.IO.limitedParallelism(1)
private val localWrites = CoroutineScope(SupervisorJob() + storeDispatcher)

/** Active-account coordinator. All UI mutations are serialized on Main. Disk work has a dedicated
 * ordered dispatcher so an older draft cannot overwrite a later save or resurrect a removed account. */
internal class HqModel(app: Application, private val disk: LocalStore,
    private val network: okhttp3.OkHttpClient = networkClient,
    private val clawTransport: okhttp3.WebSocket.Factory? = null,
    val origin: LinkedWorkspace? = null,
) : AndroidViewModel(app) {
    constructor(app: Application) : this(app, DemoStore(Vault(app)))
    var diagnosticLog by mutableStateOf(com.hqbot.android.support.InteractionLog())
        private set
    private val io = storeDispatcher
    private val storeWriter = CoalescedStoreWriter(localWrites, disk) { key, _ ->
        viewModelScope.launch { if (key.substringBefore('/') == account?.key) notice = "Couldn’t save changes to this device." }
    }
    private val avatarCache = AvatarRevisionCache()
    private val liveStreams = mutableMapOf<String, LiveStreamText>()
    private val pendingStreams = mutableMapOf<String, LiveReplyBuffer>()
    internal var backgroundGraceMs: Long = 20_000L
    private var backgroundPauseJob: Job? = null
    private var pausedInBackground = false
    private var rosterDirty = false
    private var accountScope = newScope()
    private fun newScope() = CoroutineScope(SupervisorJob(viewModelScope.coroutineContext[Job]) + Dispatchers.Main.immediate)
    @Volatile private var epoch = 0L
    private val loginLock = Any()
    private var http: GatewayHttp? = null

    /** Device-private previews share one existing, signed-in SSH session. */
    internal fun previewSession(): SshTunnel? =
        if (engine == Engine.HERMES && online && !readOnly && !switching && !credentialsForm)
            http?.client?.socketFactory as? SshTunnel else null
    @Volatile private var claw: ClawConnection? = null
    private var pairing: com.hqbot.android.claw.ClawClient? = null
    private var pairKey = ""
    @Volatile private var pairingSlot: java.util.concurrent.atomic.AtomicReference<JSONObject?>? = null
    private val sample = SampleWorkspace(Account.demo.copy(key = "demo-" + id()))
    private val sockets = mutableMapOf<String, MobileGateway>()
    private val locks = mutableMapOf<String, Mutex>()
    private val accountMutex = Mutex()
    val pool = GatewayPool(viewModelScope, disk, io, network, app)
    internal var dismissLinked: ((Boolean) -> Unit)? = null
    val linked: LinkedHub = LinkedHub(this, disk, { route ->
        HqModel(app, LinkedStore(disk, route), network, clawTransport, route)
    }, ::updatePool)
    fun canVisitLinked() = origin == null && !busyForSwitch() && !loginBusy &&
        !credentialsForm && pendingExit == null && share == null && activeMemo == null && pendingPicker == null
    fun leaveLinked() {
        if (origin == null || busyForSwitch()) return
        reviewDeparture("Return to your Bots?", "Return") { dismissLinked?.invoke(false) }
    }
    fun fullLinkedInfo() {
        val link = origin ?: return
        if (busyForSwitch() || nav.page != "bot-info" || link.bot(bots, prefs) == null) return
        reviewDeparture("Switch to " + link.source.name + " for full Bot Info?", "Switch Gateway", confirm = true) {
            dismissLinked?.invoke(true)
        }
    }
    val cardJournal = CardJournal(disk, io)
    val caretakerIndex = CaretakerIndex(disk)
    var instructionBook: com.hqbot.android.services.InstructionBook? = null
        private set
    val phones = PhoneHub(this, disk)
    val replyTransfers = ReplyTransfer(app, this, viewModelScope)
    var suggestionStore = com.hqbot.android.suggestions.SuggestionStore()
        private set
    var suggestionSession: com.hqbot.android.suggestions.SuggestionSession? = null
    private fun newCardMemory() = cardJournal.memory(localWrites) { owner ->
        viewModelScope.launch { if (account?.key == owner) notice = "Couldn’t save the card edit to this device." }
    }
    var cardMemory = newCardMemory()
        private set

    fun cardOutcome(gateway: HermesGateway, receipt: com.hqbot.android.communications.CommunicationOutcome) {
        localWrites.launch {
            try { cardJournal.outcome(receipt) } catch (_: Exception) { /* Keep the recovery marker. */ }
        }
        if (!currentGateway(gateway) || chat?.decisions?.scope != receipt.scope) return
        notice = when (receipt.status) {
            com.hqbot.android.communications.CommunicationStatus.UNCONFIRMED -> "Delivery unconfirmed. Review this chat before taking another action."
            com.hqbot.android.communications.CommunicationStatus.REFUSED -> "The Bot declined this request. Review it before retrying."
            else -> receipt.label
        }
        if (receipt.status != com.hqbot.android.communications.CommunicationStatus.REFUSED) refreshChat()
    }
    private var sampleSections by mutableStateOf(JSONObject())
    private val emptySections = JSONObject()
    private var sectionEpoch = 0L
    private var sectionEditor = false
    val sectionDocument get() = if (engine == Engine.DEMO) sampleSections else prefs.optJSONObject(BOT_SECTIONS) ?: emptySections
    fun editingSections(active: Boolean) {
        sectionEpoch++
        sectionEditor = active
    }
    fun saveSections(document: JSONObject) {
        sectionEpoch++
        if (engine == Engine.DEMO) sampleSections = document
        else if (engine == Engine.HERMES) set(BOT_SECTIONS, document)
    }
    fun refreshSectionMembers() {
        val owner = account ?: return
        accountScope.launch {
            // A pre-write list may still be in flight. Always read again after that refresh.
            while (refreshing) delay(100)
            if (account == owner && online) refresh()
        }
    }
    private var localQuotaOnLists by mutableStateOf(false)
    private var demoQuotaOnLists by mutableStateOf(false)
    val usageOnLists get() = if (engine == Engine.DEMO) demoQuotaOnLists else localQuotaOnLists
    fun moveUsage(value: Boolean) {
        if (engine == Engine.DEMO) demoQuotaOnLists = value
        else {
            localQuotaOnLists = value
            persist(USAGE_LISTS, obj("enabled" to value))
        }
    }
    private var localDockCounts by mutableStateOf(false)
    private var sampleDockCounts by mutableStateOf(false)
    val alwaysShowCounts get() = if (engine == Engine.DEMO) sampleDockCounts else localDockCounts
    fun setDockCounts(enabled: Boolean) {
        if (engine == Engine.DEMO) sampleDockCounts = enabled
        else {
            localDockCounts = enabled
            persist(DOCK_COUNTS, obj("enabled" to enabled))
        }
    }
    private var localFlatBots by mutableStateOf(false)
    private var sampleFlatBots by mutableStateOf(false)
    val flatBots get() = if (engine == Engine.DEMO) sampleFlatBots else localFlatBots
    fun saveFlatBots(value: Boolean) {
        if (engine == Engine.DEMO) sampleFlatBots = value
        else {
            localFlatBots = value
            persist("botGrouping", obj("none" to value))
        }
    }
    private var localPageActions by mutableStateOf(PageActions())
    private var samplePageActions by mutableStateOf(PageActions())
    val pageActions get() = if (engine == Engine.DEMO) samplePageActions else localPageActions
    fun savePageActions(value: PageActions) {
        if (engine == Engine.DEMO) samplePageActions = value
        else {
            localPageActions = value
            persist(PAGE_ACTIONS, value.json())
        }
    }
    var togetherEnabled by mutableStateOf(false)
        private set
    val together get() = showTogether(togetherEnabled, account, accounts)
    private var pendingFocus: GatewayFocus? = null
    var cloudFocus by mutableStateOf<GatewayFocus?>(null)
    var startGroup by mutableStateOf(false)
    var pendingRoom by mutableStateOf("")
    var activeRooms by mutableStateOf<List<GatewayRoom>>(emptyList())
        private set

    suspend fun readActiveRooms() {
        if (!online || !inForeground || engine == Engine.OPENCLAW || pages.none { it.id == "groups" }) return
        if (!together && nav.page == "conversation") return
        val owner = account ?: return
        val connection = sockets["default"] ?: api ?: return
        fun current() = account == owner && online && inForeground && currentGateway(connection)
        val rooms = visibleGatewayRooms(connection, getApplication<Application>(), ::current, roomInbox)
        if (current()) activeRooms = rooms
    }

    internal fun openMemberChat(source: MobileGateway, room: String, profile: String): Boolean {
        if (nav.page != "groups" || source !== api || !currentGateway(source) || !inForeground || switching ||
            origin != null || profile !in source.profiles || room.isBlank()) return false
        val member = bots.singleOrNull { it.key == profile && !it.hidden } ?: return false
        val thread = primaryThread(member, threads)
        if (thread.archived || thread.key in committingDeletes) return false
        open(thread)
        if (nav.page != "conversation" || selected?.key != thread.key) return false
        // Restore exactly this room on Back, even when the member owns a different socket.
        nav.conversationSlot?.let { memberReturns[it] = room }
        return true
    }

    fun openRoom(key: String) {
        if (key.isBlank() || pages.none { it.id == "groups" }) return
        startGroup = false
        pendingRoom = key
        navigate("groups")
    }
    private var reconnect: Job? = null
    private val reconnectState = ReconnectState()
    val keyboard = WorkspaceKeyboard()
    private val guidanceStarts = GuidanceStarts()
    private val autoInstructions by lazy {
        getApplication<Application>().assets.open("conversation-guidance.txt").bufferedReader().use { it.readText() }
    }

    private fun rememberGuidance(key: String) {
        val marker = digest(key)
        val recent = prefs.namesOf(GUIDANCE_STARTS)
        if (marker !in recent) set(GUIDANCE_STARTS, JSONArray((recent + marker).takeLast(512)))
    }
    var scheduleRevision by mutableStateOf(0L)
        private set
    var inForeground by mutableStateOf(true)
        private set
    val alerts = AlertDelivery(app, this, disk, io) { accountScope }
    val roomInbox = HostedInbox(this, app) { accountScope }
    val inbox = InboxDelivery(app, disk)
    var inboxDemo by mutableStateOf(false)
    fun saveQuietProjects() {
        val owner = account?.takeIf { it.engine == Engine.HERMES } ?: return
        if (projectIndex.isEmpty()) return
        val quiet = threads.filter { projectFor(it)?.allowsNotification("turnDone") == false }.map { it.key }
        val known = threads.filter { projectIndex.containsKey(it.profile) }.map { it.key }.toSet()
        localWrites.launch {
            runCatching {
                val path = owner.key + "/inbox-projects"
                val other = disk.read(path)?.namesOf("quiet").orEmpty().filterNot { it in known }
                disk.write(path, obj("quiet" to JSONArray((other + quiet).distinct().takeLast(1000))))
            }
        }
    }
    internal fun noteViewed(thread: ThreadRef) {
        val owner = account?.takeIf { it.engine == Engine.HERMES } ?: return
        InboxVisibility.selected = owner.key to thread.key
        if (!prefs.optBoolean("notifications")) return
        localWrites.launch { runCatching { disk.saveInboxRead(owner.key, thread) } }
    }
    val screens = ScreenActivityHost(this)
    private val faceSignals = FaceSignals({ accountScope })
    val pageTools = PageCollaboration()
    val reactionDelivery = ReactionDelivery(this, { accountScope }, ::cacheChat)
    var widgetRevision by mutableStateOf(0)
    var widgetJump by mutableStateOf<WidgetJump?>(null)
    var workShortcut by mutableStateOf<WorkShortcut?>(null)
    var sampleWorkLink by mutableStateOf<String?>(null)
    var sampleFavoriteLink by mutableStateOf<String?>(null)
    var favoriteVisit by mutableStateOf<FavoriteVisit?>(null)
    internal var favoriteOccupied: (() -> Boolean)? = null
    val favoriteWrites = mutableStateListOf<String>()
    internal var workOccupied: (() -> Boolean)? = null
    val taskSwitch = TaskSwitch(this) { accountScope }
    val planHub = PlanSnapshotHub({ accountScope })
    val taskLinks = TaskChatLinks(this) { accountScope }
    private val taskReminders = TaskReminders(app, disk)
    var taskAlert by mutableStateOf<AlertTarget?>(null)
    var returningPlan by mutableStateOf<com.hqbot.android.work.PlanConversation?>(null)
    var workTarget by mutableStateOf<com.hqbot.android.offers.OfferDestination?>(null)
    val workEpoch get() = epoch
    private var taskChange by mutableStateOf(0L)
    fun requestDeadlineRefresh() {
        taskChange++
        planHub.invalidate(taskChange)
    }
    val deadlineRevision get() = taskChange
    suspend fun monitorDeadlines() {
        val target = account?.takeIf { it.engine == Engine.HERMES } ?: return
        if (!prefs.taskRemindersEnabled()) {
            withContext(io) { taskReminders.remove(target.key) }
            return
        }
        while (account == target && inForeground && online && prefs.taskRemindersEnabled()) {
            val transport = workspaceApi() ?: return
            val version = taskChange
            val next = try {
                val tasks = planHub.read(transport, minRevision = version)
                if (!currentGateway(transport) || !prefs.taskRemindersEnabled()) return
                withContext(io) { taskReminders.sync(target.key, tasks) }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
            val waitMs = if (next == null) 60_000L else (next - timeNow()).coerceIn(1000L, 60_000L)
            val settled = maxOf(version, planHub.cachedRevision(transport.accountId))
            withTimeoutOrNull(waitMs) { snapshotFlow { taskChange }.first { it != settled } }
        }
    }
    internal var switching by mutableStateOf(false)
        private set
    private var login: Job? = null
    private var loginAttempt = 0L
    var accessChallenge by mutableStateOf<String?>(null)
    private val draftWrites = mutableMapOf<String, Job>()
    private val chatLoads = mutableMapOf<String, Job>()
    private var returnRead: Job? = null
    private val revisionFrames = mutableMapOf<String, MutableList<GatewayEvent>>()
    private val reloadTurns = mutableSetOf<String>()
    private val receivedTurns = linkedSetOf<String>()
    var link by mutableStateOf(LinkState.STARTING)
        private set
    var account by mutableStateOf<Account?>(null)
        private set
    var accounts by mutableStateOf<List<Account>>(emptyList())
        private set
    var credentialsForm by mutableStateOf(false)
        private set
    var loginTarget by mutableStateOf<Account?>(null)
        private set
    var loginBusy by mutableStateOf(false)
        private set
    var loginError by mutableStateOf("")
    var notice by mutableStateOf("")
    var sessionUndo by mutableStateOf<SessionBatch?>(null)
        private set
    var chatMenuVisible by mutableStateOf(false)
    private var committingDeletes by mutableStateOf(emptySet<String>())
    val deletingKeys get() = sessionUndo?.keys.orEmpty() + committingDeletes
    var connectionMessage by mutableStateOf("")
    var recoveryWarning by mutableStateOf<String?>(null)
        private set
    fun dismissRecoveryWarning() { recoveryWarning = null }
    var nav by mutableStateOf(Navigation())
    var sync by mutableStateOf<PreferenceSync?>(null)
        private set
    var prefs by mutableStateOf(JSONObject())
        private set
    var bots by mutableStateOf<List<Bot>>(emptyList())
        private set
    var threads by mutableStateOf<List<ThreadRef>>(emptyList())
        private set
    var selected by mutableStateOf<ThreadRef?>(null)
        private set
    var api by mutableStateOf<MobileGateway?>(null)
        private set
    var share by mutableStateOf<ShareDraft?>(null)
        private set
    private var readingShare: Job? = null
    var shareFailure by mutableStateOf("")
        private set
    var entry by mutableStateOf("")
    var incomingChat by mutableStateOf<AlertTarget?>(null)
    var refreshing by mutableStateOf(false)
        private set
    private val readMarkers = ReadMarkerSync()
    val clarifications = ClarificationDrafts()
    var activeQuestion by mutableStateOf<Question?>(null)
    var composing by mutableStateOf(false)
    var shortcutChoice by mutableStateOf<BotShortcut?>(null)
    var memoFor by mutableStateOf<String?>(null)
    var sampleIcon by mutableStateOf(launcherChoices.first())
    var activeMemo by mutableStateOf<MemoSession?>(null)
        private set
    var pendingExit by mutableStateOf<WorkspaceExit?>(null)
        private set

    fun beginMemo(session: MemoSession) {
        if (session.account != account?.key || session.chat != selected?.key || nav.page != "conversation" || switching) {
            session.release()
            return
        }
        activeMemo?.release()
        activeMemo = session
    }

    fun ownsMemo(session: MemoSession) = !session.released && activeMemo === session &&
        session.account == account?.key && session.chat == selected?.key && nav.page == "conversation" &&
        !credentialsForm && inForeground && !switching && pendingExit == null

    fun endMemo(session: MemoSession) {
        if (activeMemo === session) activeMemo = null
        session.release()
    }

    private fun reviewDeparture(title: String, action: String, confirm: Boolean = false, proceed: () -> Unit) {
        val extra = when {
            activeMemo != null -> "This will discard the voice memo and release the microphone."
            nav.page == "call" -> "This will end the voice session and release the microphone."
            nav.page == "phone-calls" -> "Leaving supervision does not hang up a phone call. End the call first if needed."
            dictating -> "This will discard the dictation and release the microphone."
            pendingPicker != null -> "The unfinished attachment selection will be discarded."
            else -> ""
        }
        if (extra.isEmpty() && !confirm) return proceed()
        pendingExit = WorkspaceExit(account?.key, nav.page, selected?.key, activeMemo, title,
            listOf(extra, "Your current draft stays with its chat.").filter { it.isNotBlank() }.joinToString(" "),
            action, proceed)
    }

    fun reviewExit(exit: WorkspaceExit, accept: Boolean) {
        if (pendingExit !== exit) return
        pendingExit = null
        if (!accept || !inForeground || switching || account?.key != exit.source || nav.page != exit.page ||
            selected?.key != exit.thread || activeMemo !== exit.memo) return
        if (busyForSwitch()) return
        exit.memo?.let(::endMemo)
        discardPicker()
        exit.continueToDestination()
    }
    var pendingPicker by mutableStateOf<PickerTarget?>(null)
    val dictating get() = pendingPicker?.kind == "dictate"
    fun discardPicker() { pendingPicker?.camera?.delete(); pendingPicker = null }
    val previews = mutableStateMapOf<String, MediaPointer>()
    var folderEntry by mutableStateOf<Pair<String, String>?>(null)
    var favoriteTile by mutableStateOf<FavoriteTileVisit?>(null)
    fun openFolder(path: String) {
        val source = api ?: return
        val safe = com.hqbot.android.library.GatewayPath.normal(path) ?: return
        if (currentGateway(source) && pages.any { it.id == "files" }) {
            folderEntry = source.profile to safe
            navigate("files")
        }
    }
    suspend fun exportAttachment(file: Picked, uri: android.net.Uri) {
        val owner = account ?: throw GatewayError()
        if (uri.scheme != "content" || file !in draft().files) throw GatewayError()
        val resolver = getApplication<Application>().contentResolver
        withContext(io) {
            val context = coroutineContext
            val out = resolver.openOutputStream(uri, "w") ?: throw GatewayError()
            out.use { stream ->
                AttachmentStore(disk, owner.key).copyTo(file) { bytes ->
                    context.ensureActive()
                    stream.write(bytes)
                }
            }
        }
    }
    fun preview(item: ChatMedia, file: Picked? = null, message: String? = null, slot: Int = -1) {
        val ref = selected ?: return
        val pointer = if (file != null) {
            if (file !in draft().files) return
            MediaPointer(ref.key, item, file)
        } else messageAttachment(ref.key, chat?.rows.orEmpty(), item, message, slot) ?: return
        previews[nav.tab] = pointer
        navigate("attachment")
    }
    private val conversationRoutes = mutableMapOf<Pair<String, Int>, ThreadRef>()
    // The workspace below a detail chat can belong to another Bot. Returning must
    // restore its scope without claiming that the user read the old conversation.
    private val workChatOrigins = mutableMapOf<Pair<String, Int>, WorkChatOrigin>()
    var returningWork by mutableStateOf<WorkspaceReturn?>(null)
    private val memberReturns = mutableMapOf<Pair<String, Int>, String>()
    private val workDrafts = mutableMapOf<String, com.hqbot.android.work.WorkDrafts>()
    fun planningDrafts(profile: String) = workDrafts.getOrPut(profile) { com.hqbot.android.work.WorkDrafts() }
    val favoriteQuestions = mutableStateMapOf<String, FavoriteQuestion>()
    val projectIndex = mutableStateMapOf<String, List<com.hqbot.android.projects.ProjectSummary>>()
    fun projectFor(thread: ThreadRef) = projectIndex[thread.profile]?.forChat(thread)
    val browserTabs = mutableStateMapOf<String, BrowserTabs>()
    val sideDesk = SideDesk()
    fun askSide(ref: ThreadRef, request: SideRequest): Boolean {
        if (request.text.reservedReply() || request.source.reservedReply()) {
            notice = REVIEW_CARD_NOTICE
            return false
        }
        val transport = api ?: return false
        val snapshot = chats[ref.key] ?: return false
        if (selected?.key != ref.key || snapshot.thread.profile != ref.profile ||
            nav.page != "conversation" || !currentGateway(transport)) return false
        if (request.source.isNotEmpty() && draft().text != request.source) throw GatewayError("The draft changed. Review your question again.")
        sideDesk.submit(accountScope, transport, snapshot, request) {
            currentGateway(transport) && chats[ref.key]?.runtime == snapshot.runtime
        }
        if (request.source.isNotEmpty() && draft().text == request.source)
            updateDraft(ref.key, draft().editing().copy(text = "", quote = "", input = id()), true)
        return true
    }
    val chats = mutableStateMapOf<String, ChatSnapshot>()
    val drafts = mutableStateMapOf<String, Draft>()
    val loading = mutableStateMapOf<String, Boolean>()
    val unconfirmed = mutableStateMapOf<String, PendingSend>()
    val reviewing = mutableStateMapOf<String, Boolean>()
    val transfers = mutableStateMapOf<String, Job>()
    val progress = mutableStateMapOf<String, AttachmentProgress>()
    internal var realtimeTurn: RealtimeDelivery? = null
    val sending = mutableStateMapOf<String, Boolean>()
    val answering = mutableStateMapOf<String, Boolean>()
    val chat get() = selected?.let { chats[it.key] }
    val bot get() = bots.find { it.key == selected?.profile } ?: bots.firstOrNull()
    val engine get() = account?.engine ?: Engine.HERMES
    var pluginIndex by mutableStateOf<com.hqbot.android.pluginpages.PluginPageDirectory?>(null)
        private set
    val pluginPlaces get() = if (engine == Engine.OPENCLAW) emptyList() else {
        val visible = pluginRoster()
        pluginIndex?.pages.orEmpty().filter { it.profile in visible }.map { it.place() }
    }
    fun showPluginPage(link: com.hqbot.android.pluginpages.PluginPageLink) {
        val index = pluginIndex ?: return
        val next = link.destination
        if (index.resolve(next) != link || link.profile !in pluginRoster() || !online) {
            notice = "This plugin page changed. Reopen it from More."
            return
        }
        if (nav.page == next) return
        if (nav.page == "plugin-pages" || nav.stack.isEmpty()) navigate(next)
        else if (index.resolve(nav.page)?.plugin == link.plugin) {
            val root = nav.stack.dropLast(1).lastOrNull() ?: nav.tab
            if (root == next) back()
            else nav = nav.copy(stacks = nav.stacks + (nav.tab to (nav.stack.dropLast(1) + next)))
        }
    }

    fun acceptPluginPages(index: com.hqbot.android.pluginpages.PluginPageDirectory) {
        if (engine == Engine.OPENCLAW || index.scope.account != account?.key || index.scope.roster != pluginRoster()) return
        val first = pluginIndex == null
        pluginIndex = index
        val start = prefs.text("start")
        if (first && com.hqbot.android.pluginpages.isPluginPageDestination(start) && start in pins &&
            nav == Navigation() && selected == null) nav = Navigation(start)
        else if (nav.tab !in pins) reconcileNavigation()
    }
    val readOnly get() = account?.readOnly == true
    val pages get() = Directory.shown(engine, prefs).filter { place ->
        if (!GatewayReads.available(place.id, readOnly)) return@filter false
        if (place.id == "plugin-pages" && pluginPlaces.isEmpty()) return@filter false
        if (place.id == "unconfirmed" && unconfirmed.values.none { sending[it.thread.key] != true }) return@filter false
        val current = api as? ClawGateway
        engine != Engine.OPENCLAW || clawAvailable(place.id) { method -> current?.can(method) == true }
    } + pluginPlaces
    val savedPins get() = prefs.namesOf("pins").map(Directory::canonical).distinct().ifEmpty {
        Directory.defaults(engine)
    }
    val pins get() = Directory.visible(savedPins, pages)
    val online get() = link == LinkState.ONLINE
    val focused get() = (nav.page == "conversation" || nav.page == "call") && inForeground && linked.child == null

    private fun restoreWorkspace() {
        viewModelScope.launch {
            try {
                if (origin != null) {
                    // A linked session has no authority over the app’s active account or startup preferences.
                    accounts = listOf(origin.source)
                    activate(origin.source, GatewayFocus(origin.source.key, origin.profile))
                    return@launch
                }
                val directory = withContext(io) { disk.read("directory") ?: JSONObject() }
                localQuotaOnLists = withContext(io) {
                    runCatching { disk.read(USAGE_LISTS)?.opt("enabled") == true }.getOrDefault(false)
                }
                localDockCounts = withContext(io) {
                    runCatching { disk.read(DOCK_COUNTS)?.opt("enabled") == true }.getOrDefault(false)
                }
                localFlatBots = withContext(io) {
                    runCatching { disk.read("botGrouping")?.opt("none") == true }.getOrDefault(false)
                }
                localPageActions = withContext(io) {
                    runCatching { PageActions.read(disk.read(PAGE_ACTIONS)) }.getOrDefault(PageActions())
                }
                togetherEnabled = directory.optBoolean("allGateways")
                accounts = directory.rows("accounts").map(Account::parse)
                val current = accounts.find { it.key == directory.text("current") }
                if (current != null) activate(current, launch = true) else link = LinkState.SIGN_IN
            } catch (_: Exception) {
                link = LinkState.SIGN_IN
                loginError = "Couldn’t read this device’s saved gateways. Unlock the device and reopen HQ."
            }
        }
    }

    private suspend fun saveDirectory(current: String?, items: List<Account> = accounts, together: Boolean = togetherEnabled) {
        withContext(io) {
            disk.write("directory", obj("current" to current, "accounts" to JSONArray(items.map(Account::json)), "allGateways" to together))
        }
    }

    fun inspect(address: String, access: JSONObject, done: (SignInWays) -> Unit) = loginTask {
        done(GatewayLogin(network).inspect(address, access))
    }
    fun password(ways: SignInWays, access: JSONObject, user: String, password: String) = loginTask {
        add(ways.base, Engine.HERMES, GatewayLogin(network).password(ways, access, user, password))
    }
    fun browser(ways: SignInWays, access: JSONObject, launch: (String) -> Unit) = loginTask {
        add(ways.base, Engine.HERMES, GatewayLogin(network).browser(ways, access, launch))
    }
    fun inspectHost(target: SshTarget, ready: (String) -> Unit) = loginTask {
        ready(inspectSshHost(target))
    }
    fun connectSsh(signIn: SshSignIn, dashboardUser: String, dashboardPassword: String, needsDashboard: () -> Unit) = loginTask {
        val credentials = try { signIntoDashboard(signIn, dashboardUser, dashboardPassword) }
        catch (e: GatewayError) { if (e.code == 428) needsDashboard(); throw e }
        add(signIn.target.address, Engine.HERMES, credentials)
    }
    fun connectClaw(address: String, credentials: JSONObject) = loginTask {
        val base = gatewayAddress(address, true)
        val key = digest(Engine.OPENCLAW.name + "|" + base + "|")
        val existing = withContext(io) { disk.read("$key/login") }
        val merged = JSONObject(credentials.toString()).apply {
            if (existing != null) {
                val savedBase = existing.text("base")
                if (savedBase.isNotEmpty() &&
                    com.hqbot.android.claw.ClawSetup.endpoint(savedBase) != com.hqbot.android.claw.ClawSetup.endpoint(base)) {
                    throw GatewayError("The saved account address doesn’t match.")
                }
                val savedPin = existing.text("tlsFingerprint")
                val suppliedPin = text("tlsFingerprint")
                if (savedPin.isNotEmpty()) {
                    val normalizedSaved = com.hqbot.android.claw.ClawSetup.fingerprint(savedPin)
                    if (suppliedPin.isNotEmpty() &&
                        com.hqbot.android.claw.ClawSetup.fingerprint(suppliedPin) != normalizedSaved) {
                        throw GatewayError("This gateway’s certificate pin doesn’t match the saved account.")
                    }
                    put("tlsFingerprint", normalizedSaved)
                }
                val savedKey = existing.text("privateKey")
                val savedId = existing.text("deviceId")
                if (savedKey.isNotEmpty() && savedId.isNotEmpty()) {
                    put("base", com.hqbot.android.claw.ClawSetup.endpoint(base))
                    put("privateKey", savedKey)
                    put("deviceId", savedId)
                }
            }
        }
        val fingerprint = digest(base + "|" + merged.toString())
        if (pairKey != fingerprint || pairing == null) {
            clearPairing()
            pairKey = fingerprint
            val slot = java.util.concurrent.atomic.AtomicReference<JSONObject?>()
            pairingSlot = slot
            pairing = com.hqbot.android.claw.ClawClient(
                base = base,
                credentials = merged,
                save = {},
                onEvent = { _, _ -> },
                onDisconnect = {},
                factory = clawTransport,
                timeoutMs = 30_000L,
                saveChecked = { data, commit ->
                    commit().also { ok ->
                        if (ok && pairingSlot === slot) slot.set(data)
                    }
                },
                onDisconnectError = null,
            )
        }
        val client = pairing!!
        val slot = pairingSlot ?: throw GatewayError("OpenClaw didn’t issue a device grant. Check pairing on the gateway.")
        client.connect()
        if (pairing !== client || pairingSlot !== slot) throw CancellationException()
        val device = slot.get() ?: throw GatewayError("OpenClaw didn’t issue a device grant. Check pairing on the gateway.")
        clearPairing()
        add(base, Engine.OPENCLAW, device)
    }

    private fun loginTask(block: suspend () -> Unit) {
        if (loginBusy) return
        val attempt = ++loginAttempt
        loginBusy = true
        loginError = ""
        accessChallenge = null
        login = viewModelScope.launch {
            try { block() }
            catch (cancelled: CancellationException) {
                if (attempt == loginAttempt && cancelled is kotlinx.coroutines.TimeoutCancellationException)
                    loginError = cancelled.notice()
            }
            catch (e: Exception) {
                if (attempt == loginAttempt) {
                    accessChallenge = (e as? GatewayError)?.accessAddress
                    loginError = e.notice()
                }
            }
            finally { if (attempt == loginAttempt) loginBusy = false }
        }
    }
    fun clearPairing() { pairing?.close(); pairing = null; pairKey = ""; pairingSlot = null }
    fun cancelLogin() {
        loginAttempt++
        login?.cancel()
        clearPairing()
        accessChallenge = null
        loginError = ""
        loginBusy = false
    }

    internal fun portalVault(account: String, owner: String, current: () -> Boolean) =
        PortalVault(disk, account, owner, current)

    internal suspend fun openCloud(
        gateway: com.hqbot.android.cloud.CloudGateway, current: () -> Boolean, launch: (String) -> Unit
    ): Boolean {
        fun ready() = current() && !switching && !loginBusy && !changing && sending.isEmpty()
        if (!ready() || !gateway.stillCurrent()) return false
        val credentials = GatewayLogin(network).cloud(gateway.baseUrl) { url ->
            if (!ready()) throw CancellationException("Gateway changed")
            launch(url)
        }
        if (!ready() || !gateway.stillCurrent() || !ready()) return false
        add(gateway.baseUrl, Engine.HERMES, credentials) { ready() && gateway.stillCurrent() && ready() }
        return account?.base == gateway.baseUrl && account?.engine == Engine.HERMES
    }

    private suspend fun add(base: String, engine: Engine, credentials: JSONObject,
                            allowed: suspend () -> Boolean = { true }) = accountMutex.withLock {
        if (!allowed()) throw CancellationException("Gateway changed")
        val key = digest(engine.name + "|" + base + "|" + credentials.text("user", "provider"))
        val name = credentials.optJSONObject("ssh")?.let { SshTarget.parse(it).label }
            ?: base.substringAfter("://").substringBefore('/')
        val existing = accounts.singleOrNull { it.key == key }
        val newAccount = Account(key, existing?.name ?: name, base, engine, signedInLabel(engine, credentials), existing?.readOnly == true)
        val all = if (existing == null) accounts + newAccount else accounts.map { if (it.key == key) newAccount else it }
        val previousAccount = account
        val previousAccounts = accounts
        val replacingActive = previousAccount?.key == key
        pool.forget(key)
        if (replacingActive) {
            teardown()
            link = LinkState.OFFLINE
        }
        var previousLogin: JSONObject? = null
        var previousDirectory: JSONObject? = null
        var attemptedLogin = false
        var attemptedDirectory = false
        var committed = false
        try {
            val snapshot = withContext(io) {
                disk.read("$key/login") to disk.read("directory")
            }
            previousLogin = snapshot.first
            previousDirectory = snapshot.second
            attemptedLogin = true
            withContext(io) { disk.write("$key/login", credentials) }
            attemptedDirectory = true
            saveDirectory(key, all)
            accounts = all
            committed = true
            activate(newAccount)
        } catch (e: Exception) {
            if (!committed) {
                withContext(kotlinx.coroutines.NonCancellable) {
                    var dirRestoreError: Exception? = null
                    var loginRestoreError: Exception? = null
                    if (attemptedDirectory) {
                        try {
                            withContext(io) {
                                if (previousDirectory != null) disk.write("directory", previousDirectory)
                                else disk.remove("directory")
                            }
                        } catch (ex: Exception) {
                            dirRestoreError = ex
                        }
                    }
                    if (attemptedLogin) {
                        try {
                            withContext(io) {
                                if (previousLogin != null) disk.write("$key/login", previousLogin)
                                else disk.remove("$key/login")
                            }
                        } catch (ex: Exception) {
                            loginRestoreError = ex
                        }
                    }
                    val restored = dirRestoreError == null && loginRestoreError == null
                    if (!restored) {
                        if (dirRestoreError != null) e.addSuppressed(dirRestoreError)
                        if (loginRestoreError != null) e.addSuppressed(loginRestoreError)
                        val warning = "Couldn’t restore saved gateway sign-in data. Review your gateways and sign in again."
                        recoveryWarning = warning
                        notice = warning
                        if (replacingActive) {
                            accounts = previousAccounts
                            connectionMessage = warning
                        }
                    } else if (replacingActive && previousAccount != null && account?.key == previousAccount.key) {
                        accounts = previousAccounts
                        activate(previousAccount)
                    }
                }
            }
            throw e
        }
    }

    fun openLogin(target: Account? = null) {
        if (origin != null) { notice = "Return to Gateways to sign in."; return }
        if (loginBusy || switching || (target != null && target !in accounts)) return
        cancelLogin()
        loginTarget = target
        credentialsForm = true
    }

    fun closeLogin() {
        cancelLogin()
        loginTarget = null
        credentialsForm = false
    }

    /** This is a restriction on one saved device account. Retire the old sockets on
     * both transitions so already-open panels cannot inherit newly granted writes. */
    fun changeReadOnly(target: Account, value: Boolean) {
        if (account != target || target !in accounts || target.engine == Engine.DEMO ||
            value == target.readOnly || credentialsForm || loginBusy || busyForSwitch()) return
        val revisit = selected
        switching = true
        viewModelScope.launch {
            try {
                accountMutex.withLock {
                    if (account != target || target !in accounts) return@withLock
                    if (value) inbox.disable(target, forget = true)
                    val replacement = target.copy(readOnly = value)
                    val updated = accounts.map { if (it == target) replacement else it }
                    saveDirectory(target.key, updated)
                    accounts = updated
                    pool.forget(target.key)
                    activate(replacement, revisit = revisit, gatewaySettings = true)
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                notice = "Couldn’t change access for this gateway. Check Gateways before continuing."
            } finally { switching = false }
        }
    }

    internal fun reminderJournal(origin: MobileGateway): com.hqbot.android.reminders.ReminderJournal {
        val owner = origin.accountId
        val key = owner + "/reminder-import"
        fun verify() {
            check(!origin.demo && !origin.readOnly && origin.accountId == owner &&
                !switching && api === origin && currentGateway(origin))
        }
        return com.hqbot.android.reminders.ReminderJournal(
            read = { withContext(io) { verify(); disk.read(key)?.getString("record") } },
            write = { value -> withContext(io) { verify(); disk.write(key, obj("record" to value)) } }
        )
    }

    fun renameGateway(target: Account, rawName: String) {
        val name = gatewayLabel(rawName) ?: return
        if (target !in accounts || name == target.name || target.engine == Engine.DEMO) return
        if (switching || loginBusy || changing || sending.values.any { it } || answering.values.any { it } ||
            transfers.isNotEmpty()) {
            notice = "Finish the current request before renaming this gateway."
            return
        }
        switching = true
        viewModelScope.launch {
            try {
                accountMutex.withLock {
                    if (target !in accounts) return@withLock
                    val renamed = target.copy(name = name)
                    val updated = accounts.map { if (it == target) renamed else it }
                    saveDirectory(account?.takeUnless { it.engine == Engine.DEMO }?.key, updated)
                    accounts = updated
                    if (account == target) account = renamed
                    linked.renamed()
                    updatePool()
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                notice = "Couldn’t save the new gateway name."
            } finally { switching = false }
        }
    }

    fun demo() = switch(sample.account)
    private fun updatePool(): Unit = pool.reconcile(account, accounts.filterNot { it.key == linked.source?.key },
        togetherEnabled && origin == null, inForeground)

    fun setTogether(enabled: Boolean) {
        if (engine != Engine.HERMES || switching || enabled == togetherEnabled) return
        val owner = account ?: return
        viewModelScope.launch {
            try {
                accountMutex.withLock {
                    if (account != owner || enabled && eligibleGateways(accounts).size < 2) return@withLock
                    saveDirectory(owner.key, together = enabled)
                    togetherEnabled = enabled
                    updatePool()
                }
            } catch (_: Exception) { notice = "Couldn’t save the gateway setting." }
        }
    }

    fun focusGateway(destination: GatewayFocus) {
        val section = pool.sections[destination.account] ?: return
        if (!together || section.account !in accounts) return
        if (destination.profile.isNotBlank() && section.rows.none { it.bot.key == destination.profile }) return
        if (destination.room.isNotBlank() && section.rooms.none { it.key == destination.room }) return
        switch(section.account, destination)
    }

    private fun busyForSwitch(): Boolean {
        if (changing || sending.values.any { it } || answering.values.any { it } || transfers.isNotEmpty()) {
            notice = "Finish the current transfer or request before switching gateways."
            return true
        }
        return switching
    }

    fun switch(target: Account?, focus: GatewayFocus? = null) {
        if (origin != null) return
        if (busyForSwitch() || target != null && target.engine != Engine.DEMO && target !in accounts) return
        reviewDeparture(target?.let { "Switch to " + it.name + "?" } ?: "Leave this gateway?", "Switch gateway") {
            switchNow(target, focus)
        }
    }

    private fun switchNow(target: Account?, focus: GatewayFocus? = null, alert: AlertTarget? = null) {
        if (busyForSwitch()) return
        switching = true
        cancelLogin()
        viewModelScope.launch {
            try {
                accountMutex.withLock {
                    if (target != null && target.engine != Engine.DEMO && target !in accounts) return@withLock
                    saveDirectory(target?.takeUnless { it.engine == Engine.DEMO }?.key)
                    activate(target, focus)
                    incomingChat = alert
                }
            } catch (e: Exception) { notice = "Couldn’t switch gateways. Try again." }
            finally { switching = false }
        }
    }

    fun forget(review: RemovalReview) {
        val target = review.target
        if (!inForeground || busyForSwitch() || loginBusy) return
        switching = true
        viewModelScope.launch {
            try {
                accountMutex.withLock {
                    if (!inForeground || review != removalReview(target)) {
                        notice = "Gateway details changed. Review the account again."
                        return@withLock
                    }
                    val revoked = inbox.disable(target, forget = true)
                    val wasActive = account == target
                    val web = if (wasActive) prefs.text("webProfile") else withContext(io) {
                        disk.read(target.key + "/prefs")?.text("webProfile").orEmpty()
                    }
                    val remaining = accounts - target
                    val next = review.next
                    saveDirectory(next?.takeUnless { it.engine == Engine.DEMO }?.key, remaining)
                    pool.forget(target.key)
                    accounts = remaining
                    if (wasActive) activate(next) else updatePool()
                    linked.reset()
                    if (!revoked) notice = "Gateway removed. This phone’s alert key was erased. The server registration will expire."
                    runCatching { BrowserProfiles.retire(getApplication<Application>(), web) }
                    if (incomingChat?.accountKey == target.key) incomingChat = null
                    withContext(io) {
                        storeWriter.dropPrefix("${target.key}/")
                        avatarCache.clearAccount(target.key)
                        taskReminders.remove(target.key)
                        disk.removeAccount(target.key)
                        disk.forgetLinkedDrafts(target.key, remaining)
                        if (target.engine == Engine.HERMES) {
                            com.hqbot.android.tilecreation.AndroidTileCreationStore(
                                getApplication<Application>(), target.key
                            ).eraseOnSignOut()
                        }
                        com.hqbot.android.groups.GroupFiles(getApplication<Application>(), target.key).forget()
                        com.hqbot.android.calls.CallHistory.forget(getApplication<Application>(), target.key)
                        val service = getApplication<Application>().getSystemService(android.app.NotificationManager::class.java)
                        service.activeNotifications.filter { it.tag == target.key }.forEach { service.cancel(it.tag, it.id) }
                    }
                    linked.read()
                }
            } catch (_: Exception) { notice = "The saved gateway couldn’t be removed." }
            finally { switching = false }
        }
    }

    private fun teardown() {
        linked.reset()
        diagnosticLog.clear()
        committingDeletes = emptySet()
        if (origin == null) InboxVisibility.selected = null
        inboxDemo = false
        pendingExit = null
        pluginIndex = null
        activeMemo?.let(::endMemo)
        sampleIcon = launcherChoices.first()
        keyboard.reset()
        guidanceStarts.reset()
        clarifications.clear()
        sessionUndo = null
        instructionBook?.close()
        instructionBook = null
        replyTransfers.end()
        phones.replace(null)
        screens.reset()
        faceSignals.reset()
        suggestionSession?.close()
        suggestionSession = null
        cardMemory.clear()
        cardMemory = newCardMemory()
        reactionDelivery.reset()
        ToolClipboard.clear()
        botPreviews.clear()
        planHub.reset()
        clearAllStreams()
        backgroundPauseJob?.cancel()
        backgroundPauseJob = null
        pausedInBackground = false
        rosterDirty = false
        rosterJob?.cancel()
        rosterJob = null
        avatarJob?.cancel()
        avatarJob = null
        alerts.dismissPeek()
        val oldClaw = synchronized(loginLock) {
            epoch++
            claw.also { claw = null }
        }
        flushDrafts()
        accountScope.cancel()
        returnRead = null
        taskSwitch.clear()
        taskLinks.clear()
        widgetJump = null
        workShortcut = null
        sampleWorkLink = null
        sampleFavoriteLink = null
        favoriteVisit = null
        favoriteOccupied = null
        if (origin == null) LauncherWidgets.clear(getApplication())
        http?.retire()
        http = null
        oldClaw?.close()
        sockets.values.forEach { it.close() }
        sockets.clear()
        locks.clear()
        reconnect?.cancel()
        reconnect = null
        accountScope = newScope()
        roomInbox.reset()
        api = null
        reconnectState.reset()
        activeQuestion = null
    }

    private fun activate(target: Account?, focus: GatewayFocus? = null, revisit: ThreadRef? = null,
                         gatewaySettings: Boolean = false, launch: Boolean = false) {
        if (account != null) {
            readingShare?.cancel()
            readingShare = null
            share = null
            shareFailure = ""
        }
        teardown()
        cloudFocus = null
        activeRooms = emptyList()
        pendingRoom = ""
        startGroup = false
        pendingFocus = focus?.takeIf { it.account == target?.key }
        account = target
        linked.read()
        diagnosticLog = com.hqbot.android.support.InteractionLog(target?.engine == Engine.DEMO)
        suggestionStore = target?.takeIf { it.engine == Engine.HERMES }?.let { disk.suggestions(it.key) }
            ?: com.hqbot.android.suggestions.SuggestionStore()
        instructionBook = target?.takeIf { it.engine != Engine.OPENCLAW }?.let {
            com.hqbot.android.services.InstructionBook(it.key, disk, localWrites)
        }
        if (origin == null) phones.replace(target)
        if (target != null) http = pool.drop(target.key, promote = target.engine == Engine.HERMES)
        updatePool()
        credentialsForm = false
        loginTarget = null
        bots = emptyList()
        muteTarget = null
        threads = emptyList()
        nav = Navigation()
        settingTarget = null
        memoFor = null
        composing = false
        shortcutChoice = null
        selected = null
        prefs = JSONObject()
        sampleSections = JSONObject()
        editingSections(false)
        sync = null
        changing = false
        exportRequest = null
        exportFile = null
        profileAction = null
        conversationRoutes.clear()
        workChatOrigins.clear()
        returningWork = null
        memberReturns.clear()
        workDrafts.clear()
        returningPlan = null
        discardPicker()
        previews.clear()
        folderEntry = null
        favoriteTile = null
        taskAlert = null
        workTarget = null
        projectIndex.clear()
        favoriteQuestions.clear()
        favoriteWrites.clear()
        browserTabs.clear()
        sideDesk.clear()
        chats.values.forEach { it.retireScreenshots() }
        chats.clear()
        drafts.clear()
        loading.clear()
        unconfirmed.clear()
        reviewing.clear()
        sending.clear()
        transfers.clear()
        progress.clear()
        answering.clear()
        chatLoads.clear()
        revisionFrames.clear()
        reloadTurns.clear()
        receivedTurns.clear()
        notice = ""
        connectionMessage = ""
        loginError = ""
        refreshing = false
        if (target == null) { link = LinkState.SIGN_IN; return }
        link = LinkState.CONNECTING
        if (target.engine == Engine.HERMES) accountScope.launch { watchQuietTurn() }
        accountScope.launch {
            try {
                val key = target.key
                val data = withContext(io) { disk.read("$key/prefs") ?: JSONObject() }
                prefs = data
                if (origin == null && target.engine != Engine.OPENCLAW && !target.readOnly) {
                    sync = PreferenceSync(accountScope, { if (online) gateway(defaultProfile()) else null },
                        ::currentGateway, { prefs }) { next ->
                        if (account?.key == key) { prefs = next; persist("$key/prefs", next) }
                    }
                }
                val unresolved = withContext(io) { PendingSend.list(disk.read("$key/unconfirmed")) }
                unresolved.forEach { unconfirmed[it.id] = it }
                val last = if (pendingFocus != null) "bots" else data.text("start").takeIf { it in pins } ?: pins.first()
                nav = Navigation(last)
                val cache = withContext(io) { disk.read("$key/roster") ?: JSONObject() }
                bots = cache.rows("bots").mapNotNull(Bot::parse)
                if (data.optBoolean("offline", true) && target.engine == Engine.HERMES)
                    botPreviews.restore(cache.rows("replies"), bots)
                threads = cache.rows("threads").mapNotNull { ThreadRef.parse(it) }
                if (launch && pendingFocus == null && entry.isEmpty() && share == null && readingShare == null &&
                    selected == null && nav.stack.isEmpty()) {
                    val startup = startupChat(data, bots, threads, target.readOnly, target.engine)
                    if (startup == null && !target.readOnly && data.optBoolean(OPEN_NEW) &&
                        mainBotChoices(bots, data).isNotEmpty()) composing = true
                    startup?.let { thread ->
                        selected = thread
                        nav = Navigation(if ("bots" in pins) "bots" else pins.first())
                        showChat(thread)
                        loadChat(thread)
                    }
                }
                if (gatewaySettings) {
                    if (revisit != null && bots.any { it.key == revisit.profile }) {
                        selected = revisit
                        showChat(revisit)
                    }
                    nav = nav.select("more").direct("gateway")
                }
                if (!data.optBoolean("offline", true)) withContext(io) {
                    disk.removeHistory(key, threads.map { it.key })
                    disk.remove("$key/history-index")
                }
                if (target.engine == Engine.HERMES && http == null) http = openDashboard(target, disk, io, network)
                if (target.engine == Engine.OPENCLAW) {
                    val credentials = withContext(io) { disk.read("$key/login") } ?: throw statusError(401)
                    val owner = accountScope
                    val expected = epoch
                    lateinit var connection: ClawConnection
                    connection = ClawConnection(target.base, credentials, { fresh, commit ->
                        if (synchronized(loginLock) { epoch != expected }) false
                        else kotlinx.coroutines.runBlocking(authStoreDispatcher) {
                            val previous = disk.read("$key/login")
                            if (synchronized(loginLock) { epoch != expected || claw !== connection }) false
                            else {
                                disk.write("$key/login", fresh)
                                val published = synchronized(loginLock) {
                                    epoch == expected && claw === connection && commit()
                                }
                                if (!published) {
                                    try {
                                        if (previous != null) disk.write("$key/login", previous)
                                        else disk.remove("$key/login")
                                    } catch (ex: Exception) {
                                        val warning = "Couldn’t restore the previous OpenClaw sign-in. Review your gateways and sign in again."
                                        viewModelScope.launch(Dispatchers.Main) { recoveryWarning = warning }
                                        val failure = GatewayError(warning)
                                        failure.addSuppressed(ex)
                                        throw failure
                                    }
                                }
                                published
                            }
                        }
                    }, { profile, event -> owner.launch { if (epoch == expected) onEvent(profile, event) } }, { error ->
                        owner.launch {
                            if (epoch == expected && claw === connection) {
                                connection.clearState()
                                sockets.clear()
                                activeQuestion = null
                                chats.replaceAll { _, chat -> chat.copy(runtime = "", questions = emptyList(), running = false, providerWait = null) }
                                connectionFailed(error)
                            }
                        }
                    }, factory = clawTransport, readOnly = target.readOnly)
                    synchronized(loginLock) {
                        if (epoch == expected) claw = connection else connection.close()
                    }
                    if (epoch != expected) throw CancellationException()
                }
                connect()
            } catch (e: CancellationException) { connectionFailed(e) }
            catch (error: Exception) { connectionFailed(error) }
        }
    }

    internal fun currentGateway(target: HqApi) = online && target.accountId == account?.key &&
        target.profile in bots.map { it.key } && sockets[target.profile] === target

    /** Stable workspace-wide gateway (primary/default profile) so switching active Bot doesn't churn workspace effects. */
    internal fun workspaceApi(): MobileGateway? =
        if (!online || switching) null
        else sockets[defaultProfile()]?.takeIf(::currentGateway) ?: api?.takeIf(::currentGateway)

    internal fun roomAudio(origin: MobileGateway): com.hqbot.android.groups.RoomAudio? {
        if (origin !is HermesGateway) return null
        return com.hqbot.android.groups.RoomAudio(origin, AttachmentStore(disk, origin.accountId + "/room-voice")) {
            api === origin && currentGateway(origin) && inForeground && !switching &&
                !credentialsForm && nav.page == "groups"
        }
    }

    internal suspend fun profileGateway(origin: MobileGateway, profile: String): MobileGateway {
        if (origin !== api || !currentGateway(origin) || bots.none { it.key == profile }) throw statusError(409)
        val target = gateway(profile)
        if (origin !== api || !currentGateway(origin) || !currentGateway(target)) throw statusError(409)
        return target
    }

    private suspend fun gateway(profile: String): MobileGateway {
        val expected = epoch
        val target = account ?: throw GatewayError("Choose a gateway.")
        return locks.getOrPut(profile) { Mutex() }.withLock {
            if (expected != epoch) throw CancellationException()
            sockets[profile]?.let { return@withLock it }
            val owner = accountScope
            lateinit var connection: MobileGateway
            val event: (GatewayEvent) -> Unit = { frame ->
                owner.launch { if (expected == epoch && sockets[profile] === connection) onEvent(profile, frame) }
            }
            val disconnected: (String) -> Unit = { reason ->
                owner.launch {
                    if (expected == epoch && sockets[profile] === connection) {
                        sockets.remove(profile)
                        screens.disconnected(profile)
                        chats.filterValues { it.thread.profile == profile }.forEach { (key, value) ->
                            dropStream(key)
                            value.retireScreenshots()
                            faceSignals.drop(key)
                            chats[key] = value.copy(runtime = "", questions = emptyList(), running = false,
                                detachedRuntime = if (connection is HermesGateway && value.running) value.runtime else value.detachedRuntime,
                                providerWait = null, screenshots = null, nextPrompt = null)
                        }
                        if (profile == defaultProfile() || profile == bot?.key || api === connection) {
                            activeQuestion = null
                            connectionFailed(GatewayError(reason))
                        }
                    }
                }
            }
            connection = when (target.engine) {
                Engine.HERMES -> HermesGateway(target.key, profile, http ?: throw statusError(401),
                    { bots.map { it.key } }, event, disconnected)
                Engine.OPENCLAW -> ClawGateway(target.key, profile, claw ?: throw statusError(401))
                Engine.DEMO -> DemoGateway(profile, sample, owner, event)
            }
            sockets[profile] = connection
            try {
                connection.connect()
                if (expected != epoch || sockets[profile] !== connection) throw CancellationException()
                connection
            } catch (err: Exception) {
                if (sockets[profile] === connection) sockets.remove(profile)
                connection.close()
                throw err
            }
        }
    }

    private fun defaultProfile() = if (engine == Engine.OPENCLAW) "main" else "default"

    private suspend fun connect() {
        if (refreshing) return
        refreshing = true
        try {
            val primary = gateway(defaultProfile())
            val beforeRead = sectionEpoch
            val fresh = primary.bots()
            if (fresh.isEmpty()) throw GatewayError("No Bots are visible to this account.")
            applyRoster(primary, fresh)
            if (origin == null && engine == Engine.HERMES && !sectionEditor && beforeRead == sectionEpoch &&
                primary.accountId == account?.key && fresh.map(Bot::key).distinct().size == fresh.size) {
                val prior = sectionDocument
                val next = com.hqbot.android.botsections.adoptBotSections(fresh.map(Bot::membership), prior, primary.accountId)
                if (next !== prior) saveSections(next)
            }
            api = gateway(bot?.key ?: defaultProfile())
            val (list, partial) = if (primary is ClawGateway) primary.syncSessions(threads) else primary.sessions() to emptyList()
            threads = mergeThreads(list)
            link = LinkState.ONLINE
            if (origin == null && primary is HermesGateway) reconcileOfflineFlags(primary, list)
            sync?.schedule()
            reconnectState.reset()
            connectionMessage = ""
            if (partial.isNotEmpty()) notice = "Couldn’t refresh chats for ${partial.joinToString(", ")}. Showing saved chats."
            saveRoster()
            val selectedThread = selected
            if (selectedThread != null && fresh.none { it.key == selectedThread.profile } && nav.page == "conversation") {
                selected = null
                nav = nav.back()
                notice = "This Bot is no longer available. Choose another Bot."
            }
            selected?.takeIf { !it.fresh && sending[it.key] != true }?.let { loadChat(it, reconnecting = true) }
            val request = pendingFocus
            pendingFocus = null
            if (origin != null && !origin.refreshOnly) {
                val target = origin.bot(fresh, prefs)
                if (target == null) {
                    selected = null
                    nav = Navigation("bots")
                    notice = "That linked Bot is no longer available."
                } else if (nav.page == "bots" && selected == null && inForeground) {
                    val thread = primaryThread(target, threads)
                    if (origin.info && origin.includes(thread)) {
                        // Opening information must not mark this Bot's chat read or resume it.
                        selected = thread
                        api = gateway(target.key)
                        navigate("bot-info")
                    } else open(thread)
                }
            } else if (request != null && request.account == account?.key && nav.page == "bots" && selected == null && inForeground) {
                if (request.room.isNotBlank()) openRoom(request.room)
                else if (request.profile.isNotBlank()) {
                    val target = fresh.singleOrNull { it.key == request.profile && it.key !in hiddenBots(fresh, prefs) }
                    if (target == null) notice = "That Bot is no longer available on this gateway."
                    else if (request.info && !target.hidden) {
                        selected = primaryThread(target, threads)
                        api = gateway(target.key)
                        navigate("bot-info")
                    } else if (!request.info) openBot(target)
                    else notice = "That Bot is no longer visible on this gateway."
                }
            }
        } finally { refreshing = false }
    }

    private fun mergeThreads(list: List<ThreadRef>): List<ThreadRef> {
        val read = prefs.child("read")
        return list.map { botPreviews.settle(it.withReadState(read), (read.opt(it.key) as? Number)?.toLong()) }
    }

    private fun connectionFailed(e: Throwable) {
        if (e is CancellationException && e !is kotlinx.coroutines.TimeoutCancellationException) return
        reconnect?.cancel()
        reconnect = null
        pendingFocus = null
        sessionUndo = null
        screens.reset()
        faceSignals.reset()
        link = LinkState.OFFLINE
        connectionMessage = e.notice()
        diagnosticLog.failure(e, reconnecting = true)
        val delayMs = reconnectState.onFailure(e, engine != Engine.DEMO && inForeground) ?: return
        reconnect = accountScope.launch {
            delay(delayMs)
            refresh(manual = false)
        }
    }

    fun refresh() = refresh(manual = true)
    private fun refresh(manual: Boolean) {
        if (refreshing || account == null || (!manual && !reconnectState.canAutoRetry())) return
        if (manual) reconnectState.onManualRetry()
        reconnect?.cancel()
        reconnect = null
        if (link == LinkState.OFFLINE) {
            link = LinkState.CONNECTING
            startReturnRead()
        }
        accountScope.launch {
            try { connect() } catch (e: Exception) { connectionFailed(e) }
        }
    }

    suspend fun publishShortcuts() {
        val available = pages.mapTo(mutableSetOf()) { it.id }
        withContext(io) { updateShortcuts(getApplication(), available) }
    }

    suspend fun enterWhenReady() {
        val route = entry
        if (route.isEmpty() || link == LinkState.STARTING || link == LinkState.CONNECTING) return
        if ((route.startsWith("work/") || route.startsWith("favorite/") || route in entryRoutes || route.startsWith("widget/")) &&
            (workOccupied?.invoke() == true || favoriteOccupied?.invoke() == true)) {
            entry = ""
            notice = "Finish your edits before opening a shortcut."
            return
        }
        if (route.startsWith("favorite/")) {
            entry = ""
            val accountId = account?.key ?: return
            reviewDeparture("Open this Favorite?", "Open Favorite") {
                if (accountId == account?.key) visitFavoriteShortcut(route.removePrefix("favorite/"))
            }
            return
        }
        if (route.startsWith("work/") || route == ADD_TASK) {
            entry = ""
            val source = account ?: return
            val target = if (route == ADD_TASK) WorkShortcut.newTask(source.key)
                else WorkShortcut.resolve(route.removePrefix("work/"), source.key, prefs, bots.map { it.key })
            if (target == null || source.engine == Engine.OPENCLAW || !online || pages.none { it.id == target.route }) {
                notice = "This shortcut isn’t available. Check the original gateway and its workspace settings."
                return
            }
            reviewDeparture("Open this shortcut?", "Open shortcut") {
                if (!target.stillValid(account?.key, prefs) || !online || target.addTask && readOnly) {
                    notice = "Check the gateway and your access before using this shortcut."
                } else {
                    openShortcut(target.route)
                    if (nav.page == target.route) workShortcut = target
                }
            }
            return
        }
        if (route.startsWith("widget/")) {
            entry = ""
            if (account == null) return
            reviewDeparture("Open this widget?", "Open widget") { openWidget(route.removePrefix("widget/")) }
            return
        }
        if (route.startsWith("live/")) {
            entry = ""
            val target = replyTransfers.current(route.removePrefix("live/"))
            if (target != null) reviewDeparture("Open the live reply?", "Open reply") {
                if (replyTransfers.current(route.removePrefix("live/"))?.key == target.key) open(target)
                else notice = "Live updates ended. Check Sessions for the reply."
            } else notice = "Live updates ended. Check Sessions for the reply."
            return
        }
        if (route.startsWith("alert/")) {
            val owners = accounts.map { it.key }
            val target = try { withContext(io) { disk.takeAlert(owners, route.removePrefix("alert/")) } }
                catch (_: Exception) { null }
            if (entry != route) return
            incomingChat = target
            entry = ""
            if (target == null) notice = "This alert is no longer available. Check Sessions for updates."
            return
        }
        if (account == null) return
        entry = ""
        reviewDeparture("Open this shortcut?", "Open shortcut") { openShortcut(route) }
    }

    internal fun openWidget(address: String) {
        val owner = account ?: return
        if (address == "setup" && owner.engine != Engine.OPENCLAW) {
            selectTab("more")
            searchSetting(controls.first { it.key == WIDGET_SETTINGS })
            return
        }
        val target = WidgetJump.resolve(address, owner.key, prefs)
        if (target == null || !online || owner.engine == Engine.OPENCLAW ||
            pages.none { it.id == target.kind.route }) {
            notice = "This widget isn’t available on the current gateway. Check Home screen widgets."
            return
        }
        openShortcut(target.kind.route)
        if (nav.page == target.kind.route) widgetJump = target
    }

    private fun openShortcut(route: String) {
        when {
            route in botShortcuts -> account?.let { beginShortcut(BotShortcut(it.key, route)) }
            route !in entryRoutes || pages.none { it.id == route } -> notice = "This page is unavailable for the current gateway."
            route in pins -> { selectTab(route); if (nav.stack.isNotEmpty()) selectTab(route) }
            else -> { selectTab("more"); if (nav.stack.isNotEmpty()) selectTab("more"); navigate(route) }
        }
    }

    fun openIncomingChat() {
        val target = incomingChat ?: return
        val owner = accounts.firstOrNull { it.key == target.accountKey }
        incomingChat = null
        if (owner == null || !target.valid(timeNow())) {
            notice = "This alert is no longer available."
            return
        }
        if (owner.key != account?.key) {
            reviewDeparture("Switch to " + owner.name + "?", "Switch and review", confirm = true) {
                if (owner in accounts && target.valid(timeNow())) switchNow(owner, alert = target)
            }
        } else reviewDeparture("Open this notification?", "Open notification") { displayAlert(target) }
    }

    private fun displayAlert(target: AlertTarget) {
        if (account?.key != target.accountKey) return
        if (target.kind == AlertKind.TASK) {
            if (!target.valid(timeNow()) || pages.none { it.id == "tasks" } || !prefs.taskRemindersEnabled()) {
                notice = "This task reminder is no longer available."
                return
            }
            taskAlert = target
            if ("tasks" in pins) {
                if (nav.tab != "tasks" || nav.stack.isNotEmpty()) selectTab("tasks")
            } else navigate("tasks")
            return
        }
        if (!target.valid(timeNow()) || bots.none { it.key == target.profile }) {
            notice = "This alert is no longer available."
            return
        }
        if (target.room.isNotEmpty()) {
            if (engine == Engine.HERMES && pages.any { it.id == "groups" }) openRoom(target.room)
            else notice = "This group is no longer available."
            return
        }
        if (target.kind == AlertKind.CREDIT) {
            if (engine != Engine.HERMES) return
            if (bot?.key != target.profile) openBot(bots.single { it.key == target.profile })
            navigate("billing")
            return
        }
        val thread = threads.find { it.profile == target.profile && it.sid == target.sid }
        if (thread?.archived == true) { notice = "This chat is archived."; return }
        open(thread ?: ThreadRef(target.profile, target.sid, "Conversation"))
        if (target.kind.request) accountScope.launch {
            chatLoads[target.chatKey]?.join()
            if (account?.key != target.accountKey || nav.page != "conversation" || selected?.key != target.chatKey) return@launch
            val current = target.question(chat, timeNow())
            if (!online || current == null) notice = "This request is no longer available for review. Check the chat for updates."
            else if (activeQuestion == null) activeQuestion = current
        }
    }

    private fun hasOfflineFlag(thread: ThreadRef, flag: SessionFlag) =
        prefs.child(OFFLINE_FLAGS).has(flag.field + "/" + thread.key)

    private fun forgetFlag(thread: ThreadRef, flag: SessionFlag) {
        if (hasOfflineFlag(thread, flag)) setScoped(OFFLINE_FLAGS, flag.field + "/" + thread.key, null)
    }

    private fun rememberFlag(thread: ThreadRef, flag: SessionFlag, value: Boolean): Boolean {
        val record = OfflineFlag.make(thread, flag, value) ?: return false
        if (prefs.child(OFFLINE_FLAGS).length() >= 500 && !hasOfflineFlag(thread, flag)) return false
        setScoped(OFFLINE_FLAGS, record.key, record.json())
        return true
    }

    private val offlineFlagLock = Mutex()

    private fun reconcileOfflineFlags(source: HermesGateway, rows: List<ThreadRef>) {
        if (readOnly || source.readOnly || switching || prefs.child(OFFLINE_FLAGS).length() == 0) return
        val snapshot = OfflineFlag.read(prefs.child(OFFLINE_FLAGS))
        val byKey = rows.groupBy { it.key }
        accountScope.launch {
            offlineFlagLock.withLock {
                for (pending in snapshot) {
                    if (!currentGateway(source) || readOnly || switching) return@withLock
                    val row = byKey[pending.chatKey]?.singleOrNull() ?: continue
                    val bucket = if (pending.flag == SessionFlag.PIN) "chatPins" else "read"
                    var consumed = false
                    fun current(): Boolean {
                        if (!currentGateway(source) || readOnly || switching || source.readOnly) return false
                        val token = prefs.child(OFFLINE_FLAGS).child(pending.key).text("token")
                        if ((!consumed && token != pending.token) || (consumed && token.isNotEmpty())) return false
                        val local = prefs.child(bucket).opt(row.key) ?: return false
                        val unchanged = if (pending.flag == SessionFlag.PIN) local == pending.value else
                            (local as? Number)?.toLong() == (if (pending.value) -1L else pending.activity)
                        return unchanged && threads.any { it.key == row.key && it.updated == row.updated && !it.archived }
                    }
                    if (!current()) continue
                    try {
                        val result = source.deliverOfflineFlag(pending, row, ::current) {
                            if (!current()) return@deliverOfflineFlag false
                            // Commit removal to the encrypted account store *before* the request.
                            // A crash or a lost acknowledgement must never cause another submission.
                            consumed = true
                            val after = prefs.withoutFlag(row, pending.flag)
                            prefs = after
                            storeWriter.drop(source.accountId + "/prefs")
                            localWrites.async { disk.saveChatRecord(source.accountId + "/prefs", after) }.await()
                            current()
                        }
                        if (result == FlagPlan.WAIT || !current()) continue
                        editPrefs {
                            if (!consumed) forgetFlag(row, pending.flag)
                            if (result == FlagPlan.SUPERSEDED) notice = "This chat changed while offline. HQ kept the gateway’s latest status."
                            val value = if (result == FlagPlan.SUPERSEDED) {
                                if (pending.flag == SessionFlag.PIN) row.pinned else row.unread
                            } else pending.value
                            setScoped(bucket, row.key, null)
                            threads = threads.map { if (it.key == row.key) it.flagged(pending.flag, value) else it }
                            if (selected?.key == row.key) selected = selected?.flagged(pending.flag, value)
                            chats[row.key]?.let { chats[row.key] = it.copy(thread = it.thread.flagged(pending.flag, value)) }
                        }
                        saveRoster()
                    } catch (cancel: CancellationException) { throw cancel }
                    catch (_: Exception) {
                        if (current() && consumed) notice = "This chat changed here. The gateway couldn’t confirm the update."
                    }
                }
            }
        }
    }

    private fun shareRead(thread: ThreadRef, unread: Boolean, explicit: Boolean) {
        val pending = hasOfflineFlag(thread, SessionFlag.UNREAD)
        if (!explicit && !pending && !thread.unread && (thread.readThrough == null || thread.readThrough >= thread.updated)) return
        if (readOnly) return
        if (!online && engine == Engine.HERMES) {
            rememberFlag(thread, SessionFlag.UNREAD, unread)
            return
        }
        if (pending) forgetFlag(thread, SessionFlag.UNREAD)
        val connection = api ?: return
        if (!online || connection.demo || !currentGateway(connection)) return
        if (connection is ClawGateway && (!explicit || isMain(thread))) return
        if (thread.profile !in connection.profiles) return
        readMarkers.share(accountScope, thread, unread, connection, ::gateway, current = {
            currentGateway(connection) && thread.profile in connection.profiles &&
                (prefs.child("read").optLong(thread.key) == -1L) == unread &&
                threads.any { it.key == thread.key && !it.archived && (unread || it.updated <= thread.updated) }
        }, failed = {
            if (explicit) notice = "The read status changed here. The gateway couldn’t confirm the update."
        }, accepted = {
            // The projected roster already reflects our choice. Subsequent authoritative changes
            // on iPhone or desktop must be able to replace this device's old -1 marker.
            if (prefs.child("read").has(thread.key)) setScoped("read", thread.key, null)
        })
    }

    fun markRead(targets: List<ThreadRef>, unread: Boolean) {
        val keys = targets.filterNot { it.archived || it.fresh }.mapTo(hashSetOf(), ThreadRef::key)
        val changed = threads.filter { it.key in keys && !it.archived && it.unread != unread }
        if (changed.isEmpty()) return
        val markers = prefs.child("read").copyObject()
        for (thread in changed) markers.put(thread.key, if (unread) -1L else thread.readStamp())
        set("read", markers)
        threads = mergeThreads(threads)
        for (thread in changed) {
            chats[thread.key]?.let { chats[thread.key] = it.copy(thread = it.thread.copy(unread = unread)) }
            if (selected?.key == thread.key) selected = selected?.copy(unread = unread)
            shareRead(thread, unread, explicit = true)
        }
        if (!unread) alerts.clear { it.kind in setOf(AlertKind.REPLY, AlertKind.FAILURE) && it.chatKey in keys }
        saveRoster()
    }

    fun viewed(thread: ThreadRef) {
        if (!focused || selected?.key != thread.key) return
        noteViewed(thread)
        alerts.clear { it.kind != AlertKind.TASK && it.matches(thread) }
        val current = threads.singleOrNull { it.key == thread.key } ?: return
        if (current.unread) {
            val seen = current.copy(unread = false)
            selected = seen
            threads = threads.map { if (it.key == current.key) seen else it }
            chats[current.key]?.let { chats[current.key] = it.copy(thread = seen) }
            setScoped("read", thread.key, current.readStamp())
            shareRead(current, unread = false, explicit = false)
            saveRoster()
        }
    }

    internal fun needsBackgroundConnection(): Boolean =
        realtimeTurn != null ||
            ReplyTransferStatus.active != null ||
            com.hqbot.android.calls.OngoingVoice.active != null ||
            sending.values.any { it } ||
            answering.values.any { it } ||
            transfers.isNotEmpty()

    private fun suspendPrimaryConnections() {
        if (inForeground || account == null || engine == Engine.DEMO || (sockets.isEmpty() && claw == null)) return
        pausedInBackground = true
        rosterDirty = true
        rosterJob?.cancel()
        rosterJob = null
        avatarJob?.cancel()
        avatarJob = null
        clearAllStreams()
        val openSockets = sockets.values.toList()
        sockets.clear()
        openSockets.forEach { it.close() }
        claw?.clearState()
        claw?.client?.suspendConnection()
        api = null
        if (link == LinkState.ONLINE) link = LinkState.CONNECTING
        chats.forEach { (key, value) ->
            if (value.runtime.isNotEmpty()) {
                value.retireScreenshots()
                faceSignals.drop(key)
                chats[key] = value.copy(
                    runtime = "",
                    questions = emptyList(),
                    running = false,
                    detachedRuntime = if (engine == Engine.HERMES && value.running) value.runtime else value.detachedRuntime,
                    providerWait = null,
                    screenshots = null,
                    nextPrompt = null,
                )
            }
        }
    }

    fun foreground(active: Boolean) {
        val returning = active && !inForeground
        inForeground = active
        linked.foreground(active)
        if (!active) InboxVisibility.selected = null
        else if (focused) selected?.let(::noteViewed)
        updatePool()
        if (!active) {
            alerts.dismissPeek()
            if (activeQuestion?.protectedInput == true) activeQuestion = null
            if (sessionUndo?.delete == true) {
                sessionUndo = null
                notice = "Deletion canceled. No chats were deleted."
            }
            // Requests already handed to the gateway may still finish. Do not start any more.
            committingDeletes = emptySet()
            rosterJob?.cancel()
            rosterJob = null
            backgroundPauseJob?.cancel()
            if (engine != Engine.DEMO && account != null) {
                backgroundPauseJob = accountScope.launch {
                    delay(backgroundGraceMs)
                    while (!inForeground && needsBackgroundConnection()) {
                        delay(5_000L)
                    }
                    if (!inForeground) suspendPrimaryConnections()
                }
            }
        } else {
            backgroundPauseJob?.cancel()
            backgroundPauseJob = null
            if (pausedInBackground) {
                pausedInBackground = false
                refresh(manual = false)
            } else {
                if (link == LinkState.OFFLINE && reconnectState.canAutoRetry()) refresh(manual = false)
                else if (returning && (online || link == LinkState.CONNECTING)) {
                    startReturnRead()
                    if (rosterDirty && online) refreshRoster()
                }
                pendingStreams.values.forEach { pending ->
                    if (pending.dirty) scheduleStreamFlush(pending)
                }
            }
        }
        if (!active) {
            returnRead?.cancel()
            screens.dismiss()
            flushDrafts()
            reconnect?.cancel()
            reconnect = null
        }
    }

    private fun canReadTail(current: ChatSnapshot): Boolean {
        val key = current.thread.key
        return engine == Engine.HERMES && focused && nav.page == "conversation" && !credentialsForm &&
            !switching && !changing && chat === current && !current.thread.fresh && current.questions.isEmpty() &&
            sending[key] != true && key !in transfers && key !in revisionFrames && key !in committingDeletes &&
            realtimeTurn == null && bots.any { it.key == current.thread.profile }
    }

    // Reads only. Never open a session, take the composer's loading lock or resolve a pending send here.
    private fun startReturnRead() {
        val current = chat ?: return
        if (!canReadTail(current) || loading[current.thread.key] == true && current.runtime.isNotBlank()) return
        returnRead?.cancel()
        returnRead = accountScope.launch { readTail(current) }
    }

    internal suspend fun readTail(current: ChatSnapshot, confirmedIdle: Boolean = false) {
        val client = http ?: return
        val key = current.thread.key
        val transport = sockets[current.thread.profile] as? HermesGateway
        val fresh = try { client.returnPage(current, transport, confirmedIdle) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { current }
        if (http !== client || !canReadTail(current)) return
        val next = when {
            fresh !== current -> fresh
            confirmedIdle -> {
                flushStream(key)
                (chats[key] ?: current).quietStream().copy(activeAdmission = "")
            }
            else -> return
        }
        dropStream(key)
        chats[key] = next
        faceSignals.restored(next)
        screens.clearChat(key)
        cacheChat(next)
    }

    // Each accepted frame, send, page change or account teardown cancels the old timer and any probe.
    private suspend fun watchQuietTurn() {
        snapshotFlow {
            chat?.takeIf { it.running && online && canReadTail(it) && loading[it.thread.key] != true }
        }.collectLatest { current ->
            if (current == null) return@collectLatest
            val transport = sockets[current.thread.profile] as? HermesGateway ?: return@collectLatest
            var waitMs = 45_000L
            while (true) {
                delay(waitMs)
                if (!canReadTail(current) || !currentGateway(transport)) break
                val lastDelta = pendingStreams[current.thread.key]?.lastDeltaAt
                if (lastDelta != null) {
                    val remaining = 45_000L - (timeNow() - lastDelta)
                    if (remaining > 0L) {
                        waitMs = remaining
                        continue
                    }
                }
                waitMs = 45_000L
                if (!current.quietTurnEnded(transport.readOnly, transport::rpc)) continue
                if (canReadTail(current) && currentGateway(transport)) readTail(current, confirmedIdle = true)
                break
            }
        }
    }

    private fun saveRoster() {
        val key = account?.key ?: return
        if (engine == Engine.DEMO) return
        val previews = prefs.optBoolean("offline", true)
        val botsCopy = bots
        val threadsCopy = threads.take(500)
        val repliesCopy = if (previews && engine == Engine.HERMES) botPreviews.snapshot() else null
        persistLazy("$key/roster") {
            val data = obj(
                "bots" to JSONArray(botsCopy.map(Bot::json)),
                "threads" to JSONArray(threadsCopy.map { if (previews) it.json() else it.copy(preview = "").json() }),
            )
            if (repliesCopy != null) data.put("replies", JSONArray(repliesCopy.map(BotReplyPreview::json)))
            data
        }
    }
    private fun persist(key: String, value: JSONObject?) = storeWriter.enqueue(key) { value }
    private fun persistLazy(key: String, build: () -> JSONObject?) = storeWriter.enqueue(key, build)

    private var prefsBatchDepth = 0
    private var prefsBatchDirty = false
    private var prefsBatchSync = false
    private val prefsBatchRemovedPhotos = mutableSetOf<String>()

    /** Batch multiple preference mutations into a single coalesced encrypted Vault write. */
    internal inline fun editPrefs(block: () -> Unit) {
        val owner = account?.key
        prefsBatchDepth++
        try {
            block()
        } finally {
            prefsBatchDepth--
            if (prefsBatchDepth == 0 && prefsBatchDirty) {
                prefsBatchDirty = false
                val shouldSync = prefsBatchSync
                prefsBatchSync = false
                val removedPhotos = prefsBatchRemovedPhotos.toList()
                prefsBatchRemovedPhotos.clear()
                if (owner != null && account?.key == owner) {
                    val snapshot = prefs
                    persist("$owner/prefs", snapshot)
                    if (removedPhotos.isNotEmpty()) {
                        localWrites.launch {
                            runCatching { removedPhotos.forEach { disk.remove("$owner/pictures/$it") } }
                        }
                    }
                    if (shouldSync) sync?.schedule()
                }
            }
        }
    }
    suspend fun backgroundPhoto(owner: String, photo: String): ByteArray? {
        if (owner != account?.key || photo !in prefs.backgroundPhotos()) return null
        val bytes = withContext(io) { disk.readBinary("$owner/pictures/$photo") }
        return bytes.takeIf { owner == account?.key && photo in prefs.backgroundPhotos() }
    }

    private fun applyLook(next: JSONObject, added: Pair<String, ByteArray>? = null) {
        val owner = account?.key ?: return
        val removed = prefs.backgroundPhotos() - next.backgroundPhotos()
        prefs = next
        if (added == null && prefsBatchDepth > 0) {
            prefsBatchDirty = true
            prefsBatchRemovedPhotos.addAll(removed)
            return
        }
        if (added == null && removed.isEmpty()) {
            persist("$owner/prefs", next)
            return
        }
        storeWriter.drop("$owner/prefs")
        localWrites.launch {
            try {
                if (added != null) disk.writeBinary("$owner/pictures/" + added.first, added.second)
                disk.write("$owner/prefs", next)
                removed.forEach { disk.remove("$owner/pictures/$it") }
            } catch (_: Exception) {
                viewModelScope.launch {
                    if (owner == account?.key) notice = "Couldn’t save the appearance on this device."
                }
            }
        }
    }

    fun saveLook(place: BackgroundPlace, chat: String, look: Backdrop, bytes: ByteArray?) {
        if (nav.page != place.route || switching || account == null ||
            place == BackgroundPlace.THREAD && (chat.isBlank() || selected?.key != chat)) return
        val picture = if (look.photo.isNotBlank() && bytes != null) look.photo to bytes else null
        if (look.photo.isNotBlank() && picture == null && look.photo !in prefs.backgroundPhotos()) {
            notice = "Choose the photo again."
            return
        }
        applyLook(prefs.withBackdrop(place, chat, look), picture)
        back()
    }

    fun chooseTheme(id: String, mode: String? = null, follow: Boolean = false) {
        if (account == null || switching || nav.page !in setOf(THEME_PAGE, "appearance") || skinsFor(engine).none { it.id == id }) return
        if (mode != null && mode !in listOf("system", "light", "dark")) return
        val next = prefs.copyObject().put(skinKey(engine), id)
        if (mode != null) next.put("theme", mode)
        if (engine == Engine.OPENCLAW) next.put(FOLLOW_GATEWAY_THEME, follow)
        applyLook(next)
        if (SharedDoc.SETTINGS.enabled(next)) sync?.schedule()
    }

    fun followThemeFrom(source: ClawGateway, original: com.hqbot.android.clawtheme.ThemeLocal,
                        choice: com.hqbot.android.clawtheme.ThemeChoice) {
        if (!currentGateway(source) || api !== source || !inForeground || switching || nav.page == THEME_PAGE ||
            engine != Engine.OPENCLAW || !prefs.optBoolean(FOLLOW_GATEWAY_THEME) ||
            prefs.activeSkin(engine).id != original.skin || prefs.text("theme").ifBlank { "system" } != original.mode ||
            choice.skin.localId !in allSkinIds || choice == original.selected()) return
        applyLook(prefs.copyObject().put(CLAW_SKIN, choice.skin.localId).put("theme", choice.mode.id))
    }

    fun resetAppearance() {
        if (nav.page != "appearance" || account == null || switching) return
        applyLook(prefs.resetAppearance())
        if (usageOnLists) moveUsage(false)
        if (SharedDoc.SETTINGS.enabled(prefs)) sync?.schedule()
    }

    fun restoreSettings(data: JSONObject) {
        val owner = account ?: return
        val next = prefs.copyObject()
        for (key in portablePreferences) next.put(key, data.opt(key))
        prefs = next
        reconcileNavigation()
        persist(owner.key + "/prefs", next)
    }
    fun saveFavorites(board: JSONObject) {
        val owner = account?.key ?: return
        val current = board.copyObject()
        val snippets = current.remove(com.hqbot.android.quick.LIBRARY) as? JSONArray
        val promptsChanged = snippets != null && !sameJson(prefs.opt("snippets"), snippets)
        val changed = !sameJson(prefs.opt("quickBoard"), current)
        if (!changed && !promptsChanged) return
        val next = prefs.copyObject().put("quickBoard", current)
        if (snippets != null) next.put("snippets", snippets)
        prefs = next
        persist("$owner/prefs", next)
        if (promptsChanged && SharedDoc.LIBRARY.enabled(next) || changed && SharedDoc.FAVORITES.enabled(next)) sync?.schedule()
    }
    fun set(key: String, value: Any?) {
        val owner = account?.key ?: return
        val next = prefs.shallowCopyObject()
        if (value == null) next.remove(key) else next.put(key, value)
        prefs = next
        val shouldSync = key == "synced" || SharedDoc.entries.any { key in it.localKeys && it.enabled(prefs) }
        if (prefsBatchDepth > 0) {
            prefsBatchDirty = true
            if (shouldSync) prefsBatchSync = true
        } else {
            persist("$owner/prefs", prefs)
            if (shouldSync) sync?.schedule()
        }
        if (key == "showTasks" || key == GATEWAY_TASKS || key == "pins") reconcileNavigation()
        if (value == false) {
            if (key in setOf("notifications", "liveReplies", AlertKind.REPLY.preference)) replyTransfers.end()
            if (key == "notifications" || key == "previews") alerts.clear { true }
            if (key == "notifications") {
                inboxDemo = false
                account?.takeIf { it.engine == Engine.HERMES }?.let { ownerAccount ->
                    viewModelScope.launch {
                        if (runCatching { inbox.disable(ownerAccount) }.getOrDefault(false) == false && account == ownerAccount)
                            notice = "Alerts are off here. Retry removing this device in Notifications when connected."
                    }
                }
            }
            if (key == "banners") alerts.dismissPeek()
            if (key in listOf("notifications", AlertKind.TASK.preference, "showTasks", GATEWAY_TASKS) && engine == Engine.HERMES) {
                taskAlert = null
                localWrites.launch { runCatching { taskReminders.remove(owner) } }
            }
            if (key.startsWith("notify-")) alerts.clear { it.kind.preference == key }
        }
        if (key == "offline" && value == false) {
            val legacy = threads.map { it.key } + chats.keys
            storeWriter.dropPrefix("$owner/history/")
            saveRoster()
            viewModelScope.launch {
                try { withContext(io) { disk.removeHistory(owner, legacy); disk.remove("$owner/history-index") } }
                catch (_: Exception) { notice = "Couldn’t clear the offline messages on this device." }
            }
        }
    }
    private fun reconcileNavigation() {
        val visible = pages.mapTo(mutableSetOf()) { it.id }
        val next = nav.copy(
            tab = nav.tab.takeIf { it in pins } ?: "more",
            previous = nav.previous?.takeIf { it in pins },
            stacks = nav.stacks.mapValues { (_, stack) ->
                stack.takeWhile { Directory[it] == null || it in visible }
            }
        )
        if (next != nav) restoreRoute(next)
    }
    var muteTarget by mutableStateOf<String?>(null)
    fun requestMute(key: String) {
        if (prefs.isMuted(key)) setMute(key, 0) else muteTarget = key
    }
    fun setMute(key: String, hours: Int, now: Long = timeNow()) {
        muteTarget = null
        val owner = account?.key ?: return
        if (bots.none { it.key == key }) return
        prefs = prefs.changeMute(key, hours, now)
        if (hours != 0) alerts.clear { it.room.isEmpty() && it.profile == key && it.kind.mutableByBot }
        persist("$owner/prefs", prefs)
    }
    fun saveBotOrder(pinned: List<String>, rows: List<String>) {
        val owner = account?.key ?: return
        prefs = prefs.copyObject().put("botPins", JSONArray(pinned.distinct()))
            .put("rowOrder", JSONArray(rows.distinct())).put("alphabetical", false)
        persist("$owner/prefs", prefs)
        if (SharedDoc.BOTS.enabled(prefs)) sync?.schedule()
    }

    fun updateSet(key: String, value: String) {
        val items = prefs.namesOf(key).toMutableList()
        if (!items.remove(value)) items.add(value)
        set(key, JSONArray(items.distinct()))
    }
    fun setScoped(key: String, field: String, value: Any?) {
        val child = prefs.child(key).shallowCopyObject()
        if (value == null) child.remove(field) else child.put(field, value)
        set(key, child)
    }
    fun setVisiblePins(next: List<String>) {
        val layout = Directory.layout(savedPins, pins.dropLast(1), next)
        set("pins", JSONArray(layout))
        if (nav.tab !in pins) nav = nav.copy(tab = "more")
    }

    // The roster menu must not open (and mark read) a chat to review a profile.
    // Deletion always uses the primary connection. Cancel restores the original selection.
    data class ProfileAction(val target: String, val deleting: Boolean, val previous: ThreadRef?, val connection: String)
    var profileAction by mutableStateOf<ProfileAction?>(null)
        private set

    fun reviewBotProfile(target: String, deleting: Boolean) {
        val source = api ?: return
        val primary = sockets[defaultProfile()] ?: return
        val row = bots.singleOrNull { it.key == target } ?: return
        if (origin != null || !inForeground || engine == Engine.OPENCLAW || readOnly || switching ||
            credentialsForm || changing || nav.page !in setOf("bot-info", "bots") || profileAction != null ||
            nav.page == "bot-info" && (selected?.profile != target || source.profile != target) ||
            deleting && (row.isDefault || target == primary.profile) ||
            !currentGateway(source) || !currentGateway(primary) || primary.readOnly || source.readOnly) return
        if (activeQuestion != null || pendingPicker != null) {
            notice = "Finish the open request before managing this Bot."
            return
        }
        profileAction = ProfileAction(target, deleting, selected, source.profile)
        if (deleting) {
            if (selected?.profile == target) selected = null
            api = primary
        }
        nav = nav.push("profile-manager")
    }

    private fun leaveProfileReview(next: Navigation) {
        val review = profileAction ?: return
        profileAction = null
        if (next.page !in setOf("bot-info", "bots") || !review.deleting) return
        val before = review.previous
        if (selected == null && before != null && bots.any { it.key == before.profile }) selected = before
        api = sockets[review.connection]
    }

    var botInfoVisit by mutableLongStateOf(0L)
        private set
    var settingTarget by mutableStateOf<SettingLink?>(null)
    fun searchSetting(link: SettingLink) {
        navigate(link.page)
        if (nav.page == link.page) {
            when (link.key) {
                BOT_BACKUP -> if (engine != Engine.OPENCLAW) navigate(BOT_BACKUP)
                WIDGET_SETTINGS -> if (engine != Engine.OPENCLAW) navigate(WIDGET_SETTINGS)
                LAUNCHER_PAGE -> navigate(LAUNCHER_PAGE)
                THEME_PAGE -> navigate(THEME_PAGE)
                APP_BACKGROUND -> navigate(BackgroundPlace.APP.route)
                CHAT_BACKGROUND -> navigate(BackgroundPlace.CHATS.route)
                "keyboardHelp" -> keyboard.help = true
                "deviceHistory" -> navigate(com.hqbot.android.device.DEVICE_HISTORY_ROUTE)
                "myAccount" -> navigate(ACCOUNT_DETAIL)
                "support" -> navigate("support")
                "whats-new", "privacy", "licenses" -> navigate(link.key)
                "phoneCalls" -> if (engine != Engine.OPENCLAW) phones.show()
                "cloud" -> navigate("cloud")
                "manageProfiles" -> if (engine != Engine.OPENCLAW) navigate("profile-manager")
                "compareBots" -> if (engine != Engine.OPENCLAW) navigate("compare-bots")
                else -> {
                    if (link.page == "appearance" && link.key.startsWith(SKIN_LINK) &&
                        skinsFor(engine).any { it.id == link.key.removePrefix(SKIN_LINK) }) navigate(THEME_PAGE)
                    if (link.page == "models" && link.key.startsWith("modelPolicies") && engine != Engine.OPENCLAW)
                        navigate("model-policies")
                    settingTarget = link
                }
            }
        }
    }
    fun navigate(page: String) {
        if (origin != null && !linkedRoute(page)) {
            notice = "Return to Gateways to use this page on " + origin.source.name + "."
            return
        }
        if (nav.page == "groups" && page != "groups") startGroup = false
        if (!GatewayReads.available(page, readOnly)) { notice = READ_ONLY_MESSAGE; return }
        if (page == "openclaw:models" && engine != Engine.OPENCLAW) return
        if (page != Directory.canonical(page)) { navigate(Directory.canonical(page)); return }
        settingTarget = null
        if (page != "conversation" && (Directory[page] != null ||
            com.hqbot.android.pluginpages.isPluginPageDestination(page)) && pages.none { it.id == page }) return
        if (page == "bot-info" && nav.page != page) botInfoVisit++
        nav = nav.direct(page)
    }
    fun selectTab(page: String) {
        if (origin != null) return
        if (page in pins) restoreRoute(nav.select(page))
    }
    fun back() {
        val next = nav.back()
        if (origin != null && (next.page == "bots" || next.page == "sessions")) return leaveLinked()
        if (nav.page == "conversation" && next.page == "groups") {
            nav.conversationSlot?.let { memberReturns.remove(it) }?.let { pendingRoom = it }
        }
        returningPlan = if (nav.page == "conversation" && next.page in setOf("tasks", "goals")) selected?.planChat else null
        val workParent = if (nav.page == "conversation") nav.conversationSlot?.let(workChatOrigins::remove) else null
        returningWork = workParent?.location?.takeIf { it.route == next.page }
        restoreRoute(next, workParent)
    }

    private fun restoreRoute(next: Navigation, workParent: WorkChatOrigin? = null) {
        if (nav.page == "profile-manager" && next.page != nav.page) leaveProfileReview(next)
        if (next.page != "groups") startGroup = false
        if (next.page != nav.page) workTarget = null
        if ("attachment" !in next.stacks[nav.tab].orEmpty()) previews.remove(nav.tab)
        settingTarget = null
        nav = if (origin != null || next.tab in pins) next else Navigation(pins.first())
        activeQuestion = null
        if (workParent != null && workParent.parent == null) {
            selected = null
            api = sockets[workParent.profile]
            return
        }
        val saved = workParent?.parent ?: nav.conversationSlot?.let(conversationRoutes::get) ?: return
        if (saved.key == selected?.key) return
        val current = threads.find { it.key == saved.key } ?: chats[saved.key]?.thread
        val ref = if (saved.planChat != null && current?.archived != true) saved else current ?: saved
        if (ref.profile !in bots.map { it.key } || ref.archived || ref.key in committingDeletes) {
            if (workParent != null) return
            nav = nav.copy(stacks = nav.stacks - nav.tab)
            return
        }
        if (workParent != null) {
            selected = ref
        } else {
            selected = ref.copy(unread = false)
            threads = threads.map { if (it.key == ref.key) selected!! else it }
            if (!ref.fresh) setScoped("read", ref.key, maxOf(timeNow(), ref.updated))
        }
        api = sockets[ref.profile] ?: if (engine == Engine.OPENCLAW && online) {
            val connection = claw
            val owner = account
            if (connection != null && owner != null && connection.client.ready) {
                ClawGateway(owner.key, ref.profile, connection).also { sockets[ref.profile] = it }
            } else null
        } else null
        if (api == null || (!ref.fresh && chat?.runtime.isNullOrEmpty()) || ref.key !in drafts) loadChat(ref)
    }

    fun openFromWork(thread: ThreadRef, location: WorkspaceReturn? = null) {
        val before = nav
        val source = selected
        val profile = api?.profile ?: source?.profile ?: return
        open(thread)
        if (nav != before && nav.page == "conversation" && selected?.key == thread.key) {
            nav.conversationSlot?.let { workChatOrigins[it] = WorkChatOrigin(source, profile, location) }
        }
    }

    private fun showChat(thread: ThreadRef) {
        nav = nav.push("conversation")
        nav.conversationSlot?.let {
            // Staging a draft shows the same conversation again. Keep the return target on that slot.
            if (conversationRoutes[it]?.key != thread.key) workChatOrigins.remove(it)
            if (conversationRoutes[it]?.profile != thread.profile) memberReturns.remove(it)
            conversationRoutes[it] = thread
        }
    }

    suspend fun storedDraftKeys(owner: String): Set<String> = withContext(io) { disk.draftsInUse(owner) }

    suspend fun linkedDraftProfiles(owner: String): Set<String> =
        if (origin == null && account?.key == owner && engine == Engine.HERMES) linkedProfilesInUse(disk, accounts, owner)
        else emptySet()

    fun protectedProfiles(stored: Set<String>): Set<String> = buildSet {
        fun protect(key: String) { key.threadOwner()?.let { add(it) } }
        addAll(prefs.namesOf("groupsInUse"))
        selected?.let { add(it.profile) }
        unconfirmed.values.forEach { add(it.thread.profile) }
        pendingPicker?.let { protect(it.conversation) }
        stored.filterNot { it in drafts }.forEach(::protect)
        drafts.forEach { (key, draft) -> if (!draft.empty) protect(key) }
        for (chat in chats.values) {
            if (chat.running || chat.held || chat.queue.isNotEmpty() || chat.questions.isNotEmpty()) add(chat.thread.profile)
        }
        for (map in listOf(loading, sending, reviewing)) map.forEach { (key, active) -> if (active) protect(key) }
        transfers.keys.forEach(::protect)
        sideDesk.chats.forEach { (key, turns) -> if (turns.any { it.pending }) protect(key) }
        sideDesk.drafts.forEach { (pair, text) -> if (text.isNotEmpty()) protect(pair.first) }
        workDrafts.forEach { (profile, jobs) ->
            if (jobs.tasks.isNotEmpty() || jobs.cards.isNotEmpty() || jobs.comments.isNotEmpty() ||
                jobs.jobs.isNotEmpty() || jobs.hasPlanDraft) add(profile)
        }
        browserTabs.forEach { (key, group) -> if (group.tabs.any { !it.resume && it.address.isNotBlank() }) protect(key) }
    }

    fun bindSampleProfiles() = sample.profileManager.also { it.bind(bots) }

    fun applyDemoProfile(change: com.hqbot.android.profiles.DemoProfileChange) {
        if (engine != Engine.DEMO) return
        val old = change.previousHandle
        if (old != null && old != change.handle) identityChanged(old, change.handle)
        sample.changeProfile(change)
        bots = sample.metadata.read(sample.bots).rows("profiles").mapNotNull(Bot::parse)
        threads = mergeThreads(sample.chats.values.map { it.thread }.sortedByDescending { it.updated })
    }

    fun identityChanged(old: String, new: String?) {
        val owner = account?.key ?: return
        if (old == new || engine == Engine.OPENCLAW || old == defaultProfile() || selected?.profile == old) return
        screens.disconnected(old)
        sockets.remove(old)?.close()
        locks.remove(old)
        workDrafts.remove(old)
        instructionBook?.retire(old)
        projectIndex.remove(old)
        favoriteQuestions.filterValues { it.profile == old }.keys.forEach(favoriteQuestions::remove)
        val keys = threads.filter { it.profile == old }.map { it.key } + chats.keys.filter { it.threadOwner() == old }
        keys.forEach { key ->
            chatLoads.remove(key)?.cancel()
            dropStream(key)
            faceSignals.drop(key)
            chats.remove(key)?.retireScreenshots()
            clarifications.forget(key)
            sideDesk.reset(key)
            browserTabs.remove(key)
            drafts.remove(key)
        }
        workChatOrigins.entries.removeAll { it.value.profile == old }
        if (new == null && profileAction?.target == old && profileAction?.deleting == true) {
            profileAction = null
            selected?.let { api = sockets[it.profile] }
            val otherTabs = nav.stacks - nav.tab
            nav = Navigation(tab = "bots".takeIf { it in pins } ?: pins.first(), stacks = otherTabs - "bots")
            notice = "Deleted @" + old + "."
        }
        for ((slot, ref) in conversationRoutes.toMap()) {
            if (ref.profile == old) {
                if (new == null) conversationRoutes.remove(slot)
                else conversationRoutes[slot] = ref.copy(profile = new)
            }
        }
        threads = threads.filterNot { it.profile == old }
        bots = bots.filterNot { it.key == old }
        applyLook(prefs.rebindProfile(old, new))
        saveRoster()
        val source = account
        val destinations = accounts
        viewModelScope.launch {
            try {
                withContext(io) {
                    disk.retireHistory(owner, old, keys)
                    if (source != null && source.engine == Engine.HERMES && origin == null)
                        disk.rebindLinkedBot(source, destinations, old, new)
                }
            } catch (_: Exception) {
                if (account?.key == owner) notice = "Couldn’t update saved links or clear this Bot’s old offline history."
            }
        }
    }

    fun demoBotModel(profile: String, model: ModelChoice) {
        if (engine != Engine.DEMO) return
        val index = sample.bots.indexOfFirst { it.key == profile }
        if (index >= 0) {
            sample.bots[index] = sample.bots[index].copy(model = model.model, provider = model.provider)
            bots = sample.metadata.read(sample.bots).rows("profiles").mapNotNull(Bot::parse)
        }
    }

    internal val botPreviews = BotPreviews()
    internal fun previewTransport(): HermesGateway? =
        if (!inForeground || !online || switching || engine != Engine.HERMES) null
        else (sockets[defaultProfile()] as? HermesGateway)?.takeIf(::currentGateway)

    internal fun requestBotPreviews(transport: HermesGateway, owners: List<BotChatMark>) {
        botPreviews.sync(accountScope, transport, owners, current = { owner ->
            previewTransport() === transport && nav.page == "bots" &&
                bots.any { it.primaryMark == owner && it.key !in hiddenBots(bots, prefs) }
        }) {
            if (previewTransport() === transport) {
                threads = mergeThreads(threads)
                if (prefs.optBoolean("offline", true)) saveRoster()
            }
        }
    }

    internal suspend fun loadBotPreviews(transport: HermesGateway, owners: List<BotChatMark>) {
        val changed = botPreviews.load(transport, owners) { owner ->
            previewTransport() === transport && nav.page == "bots" &&
                bots.any { it.primaryMark == owner && it.key !in hiddenBots(bots, prefs) }
        }
        if (changed && previewTransport() === transport) threads = mergeThreads(threads)
        if (changed && previewTransport() === transport && prefs.optBoolean("offline", true)) saveRoster()
    }

    private var avatarJob: Job? = null
    /** Read the authoritative roster before surfacing an acknowledged default as saved. */
    internal suspend fun checkDefaultModel(service: MobileGateway, choice: ModelChoice) {
        fun current() = service === api && currentGateway(service) && bot?.key == service.profile && !switching
        if (!current()) throw statusError(409)
        val primary = gateway(defaultProfile())
        val fresh = primary.bots()
        if (!current() || !currentGateway(primary)) throw statusError(409)
        if (!verifiedBotModel(fresh, service.profile, choice)) {
            throw GatewayError("The gateway didn’t confirm this Bot’s new model. Refresh the Bot before trying again.")
        }
        applyRoster(primary, fresh)
        saveRoster()
    }

    private fun applyRoster(primary: MobileGateway, incoming: List<Bot>) {
        avatarJob?.cancel()
        botPreviews.retain(incoming)
        val old = bots.associateBy(Bot::key)
        bots = incoming.map { bot ->
            val cached = old[bot.key]
            val kept = if (bot.hasAvatar && bot.photo.isEmpty() && cached?.headRevision == bot.headRevision &&
                cached.profileRevision == bot.profileRevision && cached.photo.isNotEmpty()) {
                cached.photo
            } else if (bot.hasAvatar && bot.photo.isEmpty() && bot.headRevision >= 0 && bot.profileRevision >= 0) {
                avatarCache.get(AvatarCacheKey(primary.accountId, bot.key, bot.headRevision, bot.profileRevision)).orEmpty()
            } else ""
            if (kept.isNotEmpty()) bot.copy(photo = kept) else bot
        }
        val missing = bots.filter { bot ->
            if (!bot.hasAvatar || bot.photo.isNotEmpty()) return@filter false
            if (bot.headRevision >= 0 && bot.profileRevision >= 0 &&
                avatarCache.get(AvatarCacheKey(primary.accountId, bot.key, bot.headRevision, bot.profileRevision)) != null) {
                return@filter false
            }
            true
        }
        if (engine != Engine.HERMES || missing.isEmpty()) return
        // Keep photo downloads out of the launch and chat paths. Stop when the roster changes.
        avatarJob = accountScope.launch {
            kotlinx.coroutines.yield()
            var changed = false
            for (candidate in missing) {
                if (sockets[primary.profile] !== primary || account?.key != primary.accountId) break
                val photo = try { primary.readAvatar(candidate.key) }
                    catch (e: CancellationException) { throw e } catch (_: Exception) { continue }
                if (candidate.headRevision >= 0 && candidate.profileRevision >= 0) {
                    avatarCache.put(
                        AvatarCacheKey(primary.accountId, candidate.key, candidate.headRevision, candidate.profileRevision),
                        photo,
                    )
                }
                if (sockets[primary.profile] === primary && candidate in bots && candidate.photo != photo) {
                    bots = bots.map { if (it == candidate) it.copy(photo = photo) else it }
                    changed = true
                }
            }
            if (changed) saveRoster()
        }
    }

    fun changeScreenNotice(original: Bot, value: Boolean) {
        if (original != bot || engine == Engine.OPENCLAW || !online || value == original.screenNotice) return
        change {
            val service = gateway(defaultProfile())
            try {
                val row = service.rpc("profiles.list", obj("include_sessions" to false))
                    .rows("profiles").singleOrNull { it.text("name") == original.key } ?: throw statusError(409)
                val patch = screenNoticeChange(row, original, value) ?: return@change
                if (!currentGateway(service) || bot != original || nav.page != "bot-info") throw statusError(409)
                if (!metaAccepted(service.rpc("profiles.configure", patch), patch))
                    throw GatewayError("The Bot changed on another device. Review the current setting.", 409)
                if (currentGateway(service) && !value && screens.state.notice?.profile == original.key) screens.dismiss()
            } finally { if (currentGateway(service)) refreshRoster() }
        }
    }

    fun shareBotDesign(original: Bot, edited: Bot) {
        if (original != bot || engine == Engine.OPENCLAW || readOnly) {
            notice = "Refresh Bots before saving the appearance."
            return
        }
        change {
            val service = gateway(defaultProfile())
            val priorLook = prefs.child("faces").child(original.key).toString()
            try {
                service.shareAppearance(original, edited) {
                    currentGateway(service) && original == bot && nav.page == "bot-info" &&
                        priorLook == prefs.child("faces").child(original.key).toString()
                }
                if (currentGateway(service) && priorLook == prefs.child("faces").child(original.key).toString()) {
                    setScoped("faces", original.key, null)
                    notice = if (service.demo) "Sample Bot updated." else "Appearance saved to the gateway."
                }
            } finally { if (currentGateway(service)) refreshRoster() }
        }
    }

    private val mainDot by androidx.compose.runtime.derivedStateOf { mainBot(bots, prefs, engine)?.key }

    fun styled(bot: Bot): Bot {
        val activity = faceSignals.forBot(bot.key, selected?.key, chats.values)
        val styled = bot.withAppearance(prefs, activity)
        return if (styled.accentDot == null && styled.color.isEmpty() && styled.form.isEmpty() &&
            styled.photo.isEmpty() && styled.seed == 0 && !styled.hasAvatar && styled.headRevision <= 0)
            styled.copy(accentDot = bot.key == mainDot) else styled
    }

    fun createBot(handle: String, name: String, description: String) {
        val clean = handle.trim()
        if (!clean.matches(Regex("[A-Za-z0-9][A-Za-z0-9_-]{0,63}")) || bots.any { it.key.equals(clean, true) }) {
            notice = "Choose an unused handle with letters, numbers, underscores or hyphens."
            return
        }
        accountScope.launch {
            try {
                if (engine == Engine.DEMO) sample.bots += Bot(clean, name.ifBlank { clean }, description)
                else {
                    val result = gateway(defaultProfile()).rpc("profiles.create", obj("name" to clean,
                        "description" to description, "share_auth" to false, "mirror_credentials" to false))
                    if (result.optBoolean("ok", true).not() || result.text("name") != clean) throw GatewayError("Check the Bot list to confirm creation.")
                }
                if (name.isNotBlank()) setScoped("faces", clean, obj("name" to name))
                refresh()
            } catch (e: Exception) { warn(e) }
        }
    }

    var changing by mutableStateOf(false)
        private set

    fun isMain(thread: ThreadRef) = thread.hidden || thread.protected || thread.title.equals("Bot Chat", true) ||
        (!thread.fresh && bots.any { it.key == thread.profile && it.primaryChat == thread.sid })

    private fun change(block: suspend () -> Unit) {
        if (changing || !online) return
        val expected = epoch
        changing = true
        accountScope.launch {
            try { block() } catch (e: Exception) { warn(e) }
            finally { if (expected == epoch) changing = false }
        }
    }

    fun recoverQueue(reviewed: ChatSnapshot, action: QueueRecovery) {
        if (reviewed != chat || sending[reviewed.thread.key] == true) return
        val transport = api as? HermesGateway ?: return
        change {
            try { notice = transport.recoverQueue(reviewed, action) }
            finally { if (selected?.key == reviewed.thread.key) loadChat(reviewed.thread) }
        }
    }

    fun changeQueue(row: Queued, action: QueueAction, text: String = "") {
        val state = chat ?: return
        val transport = api as? HermesGateway ?: return
        change {
            try {
                transport.queueAction(state, row, action, text)
                val cards = state.suggestions
                if (action == QueueAction.CANCEL && currentGateway(transport) && cards != null && row.suggestionId != null &&
                    chat?.runtime == state.runtime && chat?.thread?.key == state.thread.key && chat?.generation == state.generation) {
                    suggestionStore.cancelled(cards.scope, row.suggestionId)
                }
                notice = when (action) {
                    QueueAction.REPLACE -> "Edited message moved to the end of the queue."
                    QueueAction.STEER -> "Steering requested."
                    QueueAction.CANCEL -> "Message cancelled."
                }
            } finally { if (selected?.key == state.thread.key) loadChat(state.thread) }
        }
    }

    fun refreshChat() {
        selected?.let { if (!it.fresh) loadChat(it) }
    }

    /** Never use a locally staged model as evidence for a subsequent speed change. */
    internal suspend fun rereadModel(key: String): ChatSnapshot? {
        val previous = chat ?: return null
        if (selected?.key != key || previous.thread.fresh || loading[key] == true || sending[key] == true) return null
        refreshChat()
        chatLoads[key]?.join()
        return chat?.takeIf { selected?.key == key && it !== previous }
    }

    fun canRevise(plan: TurnPlan): Boolean {
        if (readOnly) return false
        val ref = plan.chat.thread
        val current = chat ?: return false
        return selected?.key == ref.key && nav.page == "conversation" && online && inForeground &&
            currentGateway(api ?: return false) && api?.profile == ref.profile && api?.revisionProtocol() == plan.protocol &&
            !changing && sending[ref.key] != true && loading[ref.key] != true && ref.key !in transfers &&
            unconfirmed.values.none { it.thread.key == ref.key } && threadLinks().none { it.key == ref.key } &&
            plan.validFor(current)
    }

    fun revise(plan: TurnPlan, edited: String) {
        val owner = account ?: return
        val service = api ?: return
        val ref = plan.chat.thread
        val key = ref.key
        if (!canRevise(plan)) { notice = "The chat changed. Review it again."; return }
        val replacement = try { if (plan.replaces) Draft(text = plan.words(edited)) else null }
            catch (e: GatewayError) { warn(e); return }
        val entry = replacement?.let { PendingSend(ref, it.copy(uncertain = true)) }
        val expected = epoch
        change {
            sending[key] = true
            var completed = false
            var cut = false
            var logged = false
            try {
                // Store the replacement independently. A teardown during either RPC must leave
                // the words recoverable without overwriting an unrelated composer draft.
                if (entry != null) {
                    unconfirmed[entry.id] = entry
                    val record = PendingSend.record(unconfirmed.values)
                    storeWriter.drop(owner.key + "/unconfirmed")
                    withContext(io) { disk.write(owner.key + "/unconfirmed", record) }
                    logged = true
                }
                val receipt = plan.execute(service, replacement, valid = { before ->
                    inForeground && online && nav.page == "conversation" && api === service && currentGateway(service) &&
                        selected?.key == key && chats[key] == before && loading[key] != true && before.idleForRevision
                }, beforePost = { revisionFrames[key] = mutableListOf() }, applyHead = { head ->
                    if (epoch != expected || !currentGateway(service)) throw GatewayError("The connection changed.")
                    cut = true
                    chats[key] = head
                    if (selected?.key == key) selected = head.thread
                    upsert(head.thread)
                    cacheChat(head)
                }, sampleCut = { if (engine == Engine.DEMO) sample.chats[key] = it })
                if (receipt != null && entry != null) {
                    if (receipt.status !in setOf("started", "streaming", "terminal")) {
                        savePending(entry.copy(admission = receipt.admission))
                        throw GatewayError("The gateway didn’t confirm the replacement.")
                    }
                    val next = requireNotNull(chats[key]).replacedPrompt(entry.draft, receipt)
                    chats[key] = next
                    if (selected?.key == key) selected = next.thread
                    upsert(next.thread)
                    cacheChat(next)
                    finishPending(entry)
                    reloadTurns += key
                    if (focused && selected?.key == key) playChatSound(reply = false)
                } else notice = "Chat rewound."
                completed = true
            } catch (e: Exception) {
                if (expected == epoch && e !is CancellationException) {
                    if (entry != null && !logged) unconfirmed.remove(entry.id)
                    notice = when {
                        !logged && entry != null -> "Couldn’t save a recovery copy. The chat wasn’t changed."
                        entry == null -> e.notice()
                        cut -> "Chat rewound. Check the replacement in Sessions → Unconfirmed messages."
                        else -> "Check the chat before trying again. Your text is in Sessions → Unconfirmed messages."
                    }
                }
            } finally {
                if (expected == epoch) {
                    val buffered = revisionFrames.remove(key).orEmpty()
                    sending.remove(key)
                    if (completed) buffered.forEach { onEvent(ref.profile, it) }
                    if (!completed || key in reloadTurns && chats[key]?.running != true) {
                        reloadTurns.remove(key)
                        if (online) loadChat(ref)
                    }
                }
            }
        }
    }

    fun branchChat(review: BranchReview) {
        val action = HistoryAction.BRANCH
        val current = chat ?: return
        val row = review.row
        if (readOnly || !online || !review.matches(current)) {
            notice = "The chat changed. Review the branch again."
            return
        }
        val parent = current.thread
        if (parent.fresh || current.running || sending[parent.key] == true || row?.let { it !in current.rows } == true) return
        val service = api ?: return
        val request = digest(parent.key + "/" + action.name + "/" + row?.key)
        change {
            val child = when (service) {
                is HermesGateway -> {
                    val fence = prefs.child("pendingWrites").optJSONObject(request)?.let(Revision::parse)
                    val sid = try {
                        service.historyAction(current, action, row, fence, authorized = {
                            currentGateway(service) && service === api && !readOnly && chat?.let(review::matches) == true
                        }) { setScoped("pendingWrites", request, it.json()) }
                    } catch (e: GatewayError) {
                        if (e.code != 0) setScoped("pendingWrites", request, null)
                        if (e.code == 409 && currentGateway(service) && selected?.key == parent.key) loadChat(parent)
                        throw e
                    }
                    setScoped("pendingWrites", request, null)
                    sid
                }
                is DemoGateway -> {
                    val listing = if (row == null) current.rows else current.rows.take(current.rows.indexOf(row) + 1)
                    val ref = parent.copy(sid = id(), title = "Branch · " + parent.title, pinned = false,
                        savedInfo = SavedSessionInfo(model = current.model.model, messages = listing.size.toLong()),
                        hidden = false, archived = false, updated = timeNow(), preview = listing.lastOrNull()?.text.orEmpty())
                    sample.chats[ref.key] = ChatSnapshot(ref, ref.sid, listing, generation = 1, model = current.model)
                    ref.sid
                }
                else -> throw statusError(405)
            }
            if (child != null) {
                val thread = ThreadRef(parent.profile, child, "Branch · " + parent.title, updated = timeNow(),
                    project = parent.project, cwd = parent.cwd)
                upsert(thread)
                if (selected?.key == parent.key && nav.page == "conversation") {
                    nav = nav.copy(stacks = nav.stacks + (nav.tab to (nav.stack + "conversation")))
                    open(thread)
                } else notice = "Branch created in Sessions."
            } else notice = "Check Sessions to verify the new branch."
        }
    }

    private fun canDelete(thread: ThreadRef): Boolean {
        val live = chats[thread.key]
        return !readOnly && !isMain(thread) && !thread.fresh && engine != Engine.OPENCLAW &&
            thread.profile in bots.map(Bot::key) && !switching && inForeground &&
            unconfirmed.values.none { it.thread.key == thread.key } && sending[thread.key] != true &&
            thread.key !in transfers && drafts[thread.key]?.uncertain != true &&
            loading[thread.key] != true && answering[thread.key] != true &&
            live?.running != true && live?.held != true && live?.questions.isNullOrEmpty() && live?.queue.isNullOrEmpty()
    }

    private fun deletionReady(item: SessionUndo) = item.delete && drafts[item.thread.key] == item.draft &&
        item.stillMatches(threads.firstOrNull { it.key == item.thread.key }, currentGateway(item.service),
            inForeground, canDelete(item.thread))

    fun deleteAfterUndo(thread: ThreadRef) {
        val previous = sessionUndo
        if (thread.key in deletingKeys || !canDelete(thread) || !online || changing) {
            notice = "Wait for pending work to finish before deleting this chat."
            return
        }
        val draft = drafts[thread.key]
        change {
            val service = gateway(thread.profile)
            val revision = if (service.demo) null else service.readRevision(thread.sid)
            val candidate = SessionUndo(service, thread, delete = true, revision = revision, draft = draft)
            // Undo, a lost window, or a changed chat during the snapshot also retires this request.
            if (previous !== sessionUndo || !deletionReady(candidate)) {
                notice = "Deletion canceled. Check the chat in Sessions."
            } else {
                sessionUndo = if (previous?.delete == true) previous.append(candidate) ?: previous
                    else SessionBatch(candidate)
            }
        }
    }

    fun finishUndo(undo: SessionBatch, undoPressed: Boolean) {
        if (undo !== sessionUndo) return
        sessionUndo = null
        if (undo.delete == undoPressed) return
        if (!undo.delete) {
            val item = undo.items.single()
            val current = threads.firstOrNull { it.key == item.thread.key }
            if (item.stillMatches(current, currentGateway(item.service), inForeground, !changing))
                changeChat(current ?: item.thread, archive = false)
            else notice = "The chat changed. Review it again in Sessions."
            return
        }
        if (changing || !online || !inForeground || switching) {
            notice = "Deletion canceled. Check the chats in Sessions."
            return
        }
        val expected = epoch
        committingDeletes = undo.keys
        change {
            var failed = 0
            try {
                for (item in undo.items) {
                    try {
                        if (expected != epoch || item.thread.key !in committingDeletes || !deletionReady(item))
                            throw statusError(409)
                        applyChatEdit(item.thread, removal = item)
                    } catch (e: CancellationException) {
                        if (e !is kotlinx.coroutines.TimeoutCancellationException) throw e
                        failed++
                        diagnosticLog.failure(e)
                    } catch (e: Exception) {
                        failed++
                        diagnosticLog.failure(e)
                    } finally {
                        if (expected == epoch) committingDeletes = committingDeletes - item.thread.key
                    }
                }
            } finally {
                if (expected == epoch) {
                    committingDeletes = emptySet()
                    if (failed > 0) notice = if (failed == 1)
                        "Couldn’t confirm one deletion. Check the chat in Sessions."
                    else "Couldn’t confirm $failed deletions. Check the chats in Sessions."
                }
            }
        }
    }

    fun changeChat(thread: ThreadRef, title: String? = null, archive: Boolean? = null, onApplied: () -> Unit = {}) {
        if (readOnly) { notice = "This connection is read-only."; return }
        if (deletingKeys.isNotEmpty()) { notice = "Finish or undo the pending deletion first."; return }
        if (!online || thread.fresh || thread.profile !in bots.map(Bot::key)) return
        if (isMain(thread)) { notice = "This conversation is protected."; return }
        val owner = account?.key
        change {
            applyChatEdit(thread, title, archive)
            if (account?.key == owner) onApplied()
        }
    }

    private suspend fun applyChatEdit(thread: ThreadRef, title: String? = null, archive: Boolean? = null,
                                      removal: SessionUndo? = null) {
        val remove = removal != null
        val owner = account ?: throw statusError(409)
        var updated = thread
        val service = gateway(thread.profile)
        if (removal != null && (removal.service !== service || removal.thread != thread ||
                thread.key !in committingDeletes || !deletionReady(removal))) throw statusError(409)
        if (remove && unconfirmed.values.any { it.thread.key == thread.key })
            throw GatewayError("Review unconfirmed messages in Sessions before deleting this chat.")
        if (remove && (chats[thread.key]?.running == true || sending[thread.key] == true)) throw GatewayError("Wait for the current reply before deleting the chat.")
        if (service.demo) {
            updated = thread.copy(title = title ?: thread.title, archived = archive ?: thread.archived)
            if (remove) sample.chats.remove(thread.key) else sample.chats[thread.key]?.let {
                sample.chats[thread.key] = it.copy(thread = updated)
            }
        } else if (engine == Engine.OPENCLAW) {
            if (remove) throw GatewayError("Manage this conversation in OpenClaw.")
            updated = (service as ClawGateway).update(thread, title, archive)
        } else {
            val token = digest(thread.key + "/" + title + "/" + archive + "/" + remove)
            val pending = prefs.child("pendingWrites").optJSONObject(token)?.let(Revision::parse) ?: removal?.revision
            if (removal != null && pending != null) setScoped("pendingWrites", token, pending.json())
            updated = try {
                service.editThread(thread, title, archive, remove, { setScoped("pendingWrites", token, it.json()) }, pending) {
                    currentGateway(service) && (removal == null || thread.key in committingDeletes && deletionReady(removal))
                }
            } catch (e: GatewayError) {
                if (e.code != 0) setScoped("pendingWrites", token, null)
                throw e
            }
            if (!remove) setScoped("pendingWrites", token, null)
        }
        if (archive == true && currentGateway(service)) sessionUndo = SessionBatch(SessionUndo(service, updated))
        if (remove) {
            alerts.clear { it.matches(thread) && it.kind != AlertKind.TASK }
            val tabs = conversationRoutes.filterValues { it.key == thread.key }.keys.map { it.first }
            conversationRoutes.entries.removeAll { it.key.first in tabs }
            workChatOrigins.entries.removeAll { it.key.first in tabs || it.value.parent?.key == thread.key }
            nav = nav.copy(stacks = nav.stacks - tabs.toSet())
            dropStream(thread.key)
            faceSignals.drop(thread.key)
            chats.remove(thread.key)?.retireScreenshots()
            clarifications.forget(thread.key)
            editPrefs {
                val token = digest(thread.key + "/" + title + "/" + archive + "/" + remove)
                if (prefs.child("pendingWrites").has(token)) setScoped("pendingWrites", token, null)
                updateWebTabs(thread.key, null)
                if (prefs.child(THREAD_BACKGROUNDS).has(thread.key))
                    applyLook(prefs.withBackdrop(BackgroundPlace.THREAD, thread.key, Backdrop("chats", 30)))
                if (thread.key in prefs.namesOf("botChatShortcuts")) updateSet("botChatShortcuts", thread.key)
                for (flag in SessionFlag.entries) forgetFlag(thread, flag)
                for (bucket in listOf("read", "chatPins", "chatModels")) {
                    if (prefs.child(bucket).has(thread.key)) setScoped(bucket, thread.key, null)
                }
                val remaining = threadLinks().filterNot { it.key == thread.key || it.profile == thread.profile && it.anchor.parentId == thread.sid }
                set("botThreads", JSONArray(remaining.map { it.json(local = true) }))
            }
            threads = threads.filterNot { it.key == thread.key }
            draftWrites.remove(thread.key)?.cancel()
            drafts.remove(thread.key)?.files?.forEach { discardAttachment(owner.key, it) }
            persist(owner.key + "/draft/" + thread.key, null)
            persist(owner.key + "/history/" + thread.key, null)
            localWrites.launch {
                runCatching { disk.updateCardEdits(owner.key) { it.removeChat(thread.key) } }.onFailure {
                    viewModelScope.launch { if (account?.key == owner.key) notice = "Couldn’t clear local card edits." }
                }
            }
            saveRoster()
        } else {
            upsert(updated)
            chats[thread.key]?.let { chats[thread.key] = it.copy(thread = updated) }
        }
        if (selected?.key == thread.key) {
            if (remove || updated.archived) {
                selected = null
                val fallbackProfile = bots.firstOrNull()?.key ?: defaultProfile()
                api = sockets[fallbackProfile] ?: if (engine == Engine.OPENCLAW && online) {
                    val connection = claw
                    val owner = account
                    if (connection != null && owner != null && connection.client.ready) {
                        ClawGateway(owner.key, fallbackProfile, connection).also { sockets[fallbackProfile] = it }
                    } else null
                } else null
                nav = Navigation(if ("sessions" in pins) "sessions" else pins.first())
            } else selected = updated
        }
    }

    fun openNested(thread: ThreadRef) {
        if (nav.page != "conversation" || selected?.profile != thread.profile || thread.key == selected?.key) return
        nav = nav.copy(stacks = nav.stacks + (nav.tab to (nav.stack + "conversation")))
        open(thread)
    }
    fun startThread(row: Bubble) {
        val parent = selected ?: return
        val state = chat ?: return
        if (engine == Engine.OPENCLAW || parent.fresh || row !in state.rows || row.partial ||
            row.role !in setOf("user", "assistant") || threadLinks().any { it.key == parent.key }) return
        openNested(ThreadRef(parent.profile, "", "Thread", project = parent.project, cwd = parent.cwd,
            origin = ThreadAnchor(parent.sid, row.key, row.rowId), projectId = parent.projectId))
    }
    private fun linkThread(origin: ThreadAnchor, child: ThreadRef) {
        val links = SideThread.merge(listOf(SideThread(child.sid, child.profile, origin, timeNow())) + threadLinks())
        set("botThreads", JSONArray(links.map { it.json(local = true) }))
    }
    fun openImported(origin: MobileGateway, transport: MobileGateway, sid: String, title: String, folder: String) {
        if (origin !== api || !currentGateway(origin) || !currentGateway(transport) || !inForeground ||
            nav.page != "import-sessions" || !com.hqbot.android.library.validSession(sid) ||
            sid.startsWith("cron_output:") || switching || credentialsForm) return
        val thread = threads.find { it.sid == sid && it.profile == transport.profile }
            ?: ThreadRef(transport.profile, sid, title, updated = timeNow(), cwd = folder)
        upsert(thread)
        openFromWork(thread)
        refreshRoster()
    }
    fun beginProjectChat(summary: com.hqbot.android.projects.ProjectSummary, profile: String) {
        val bot = bots.singleOrNull { it.key == profile } ?: throw statusError(4064)
        val thread = summary.newThread(bot.key, engine == Engine.DEMO)
        if (!prefs.child("chatModels").has(thread.key) && (summary.model != null || summary.reasoningEffort != null)) {
            val defaults = ModelChoice(summary.model ?: bot.model, summary.provider ?: bot.provider, summary.reasoningEffort.orEmpty())
            setScoped("chatModels", thread.key, defaults.json())
        }
        open(thread)
    }

    fun openProjectChat(origin: HqApi, profile: String, sid: String): String? {
        if (!currentGateway(origin) || sid.isBlank() || bots.none { it.key == profile }) {
            notice = "This project chat is no longer available."
            return null
        }
        val thread = threads.firstOrNull { it.profile == profile && it.sid == sid }
            ?: if (origin.demo) sample.projectChat(profile, sid) ?: return null else ThreadRef(profile, sid, "Project chat")
        if (thread.archived) { notice = "Restore this chat from Sessions first."; return null }
        open(thread)
        return thread.key
    }

    fun openBot(bot: Bot) {
        open(primaryThread(bot, threads))
    }
    fun newChat(bot: Bot, project: String = "", cwd: String = "", projectId: String = "") =
        open(ThreadRef(bot.key, "", "New chat", project = project, cwd = cwd, projectId = projectId))
    fun open(thread: ThreadRef) {
        if (origin != null && (!origin.includes(thread) || origin.bot(bots, prefs) == null)) {
            notice = "Choose a chat for this linked Bot."
            return
        }
        if (bots.none { it.key == thread.profile }) return
        if (thread.key in committingDeletes) return
        if (thread.key in deletingKeys) sessionUndo = null
        activeQuestion = null
        selected = thread.copy(unread = false)
        threads = threads.map { if (it.key == thread.key) it.copy(unread = false) else it }
        if (!thread.fresh) {
            setScoped("read", thread.key, thread.readStamp())
            shareRead(thread, unread = false, explicit = false)
        }
        showChat(thread)
        if (sockets[thread.profile] != null) api = sockets[thread.profile]
        else if (engine == Engine.OPENCLAW && online) {
            val connection = claw
            val owner = account
            if (connection != null && owner != null && connection.client.ready) {
                val wrapper = ClawGateway(owner.key, thread.profile, connection)
                sockets[thread.profile] = wrapper
                api = wrapper
            }
        }
        if (chats[thread.key]?.running != true || api?.profile != thread.profile) loadChat(thread)
    }

    private fun loadChat(thread: ThreadRef, reconnecting: Boolean = false) {
        val owner = account ?: return
        val key = thread.key
        if (loading[key] == true || sending[key] == true) return
        loading[key] = true
        chatLoads[key] = accountScope.launch {
            try {
                val offline = prefs.optBoolean("offline", true)
                val cached = withContext(io) {
                    val draft = disk.read(owner.key + "/draft/" + key)?.let(Draft::parse)
                    val chat = if (offline && owner.engine != Engine.DEMO && !thread.fresh)
                        disk.read(owner.key + "/history/" + key)?.let(::cachedSnapshot) else null
                    draft to chat
                }
                drafts.putIfAbsent(key, cached.first ?: Draft())
                if (prefs.optBoolean("offline", true) && cached.second != null) chats.putIfAbsent(key, cached.second!!)
                if (thread.fresh) chats[key] = ChatSnapshot(thread, "")
                if (!online) return@launch
                val transport = gateway(thread.profile)
                if (selected?.key == key) api = transport
                if (!thread.fresh) {
                    val opening = chats[key]
                    val loaded = transport.open(thread).keepPromptFrom(chats[key])
                    val latest = chats[key]
                    if (sockets[thread.profile] !== transport || reconnecting && transport is HermesGateway &&
                        latest !== opening && latest != null && latest.runtime.isNotEmpty() && latest.recovered == null) {
                        loaded.retireScreenshots()
                        return@launch
                    }
                    val resumed = if (transport !is ClawGateway && loaded.thread.unread &&
                        prefs.child("read").optLong(key, -1L) >= loaded.thread.updated)
                        loaded.copy(thread = loaded.thread.copy(unread = false)) else loaded
                    val snap = if (reconnecting && transport is HermesGateway) resumed.afterReconnect(latest) else resumed
                    clarifications.reconcile(snap)
                    alerts.questionsChanged(null, snap)
                    chats[key]?.takeIf { it.screenshots !== snap.screenshots }?.retireScreenshots()
                    dropStream(key)
                    faceSignals.restored(snap)
                    chats[key] = snap
                    if (selected?.key == key) selected = snap.thread
                    cacheChat(snap)
                    val unresolved = unconfirmed.values.filter { it.thread.key == key }
                    for (entry in unresolved) {
                        val confirmed = entry.matches(loaded) || (transport is ClawGateway && try {
                            transport.checkDelivery(thread, entry.id)
                        } catch (e: CancellationException) {
                            if (e !is kotlinx.coroutines.TimeoutCancellationException) throw e
                            false
                        } catch (_: Exception) { false })
                        if (confirmed) finishPending(entry)
                    }
                    val currentDraft = drafts[key]
                    if (currentDraft?.uncertain == true && unconfirmed.values.none { it.thread.key == key && it.id == currentDraft.input }) {
                        val entry = PendingSend(thread, currentDraft)
                        val confirmed = entry.matches(loaded) || (transport is ClawGateway && try {
                            transport.checkDelivery(thread, entry.id)
                        } catch (e: CancellationException) {
                            if (e !is kotlinx.coroutines.TimeoutCancellationException) throw e
                            false
                        } catch (_: Exception) { false })
                        if (confirmed) finishPending(entry) else savePending(entry)
                    }
                    if (transport is ClawGateway && snap.thread.unread && !snap.thread.archived &&
                        !isMain(snap.thread) && !snap.running && transport.can("sessions.patch")) {
                        try {
                            val cleared = transport.markUnread(snap.thread, false)
                            upsert(cleared)
                            chats[key]?.let { chats[key] = it.copy(thread = cleared) }
                            if (selected?.key == key) selected = cleared
                        } catch (e: CancellationException) { throw e }
                        catch (_: Exception) { /* Local read state stays updated if gateway rejects patch. */ }
                    }
                }
            } catch (e: Exception) { warn(e) }
            finally { loading.remove(key); chatLoads.remove(key) }
        }
    }
    fun loadOlder() {
        val active = chat ?: return
        val page = active.older ?: return
        val key = active.thread.key
        if (loading[key] == true) return
        loading[key] = true
        accountScope.launch {
            try {
                var previous: JSONObject? = null
                var earlier: ChatSuggestions? = null
                val transport = gateway(active.thread.profile)
                val (history, next) = when (transport) {
                    is HermesGateway -> transport.history(active.thread, page, active.runtime, suggestions = { data ->
                        active.suggestions?.withPage(data, earlier = true)?.also { earlier = it }
                    }) { data -> previous = data; null }
                    is ClawGateway -> transport.earlier(active.thread, page)
                    else -> return@launch
                }
                val latest = chats[key] ?: return@launch
                if (latest.runtime != active.runtime || active.generation != latest.generation ||
                    sockets[active.thread.profile] !== transport) return@launch
                flushStream(key)
                val synced = chats[key] ?: latest
                val activity = previous?.let { synced.activity?.withPage(it, earlier = true) } ?: synced.activity
                val cards = if (synced.suggestions === active.suggestions) earlier ?: synced.suggestions
                    else previous?.let { synced.suggestions?.withPage(it, earlier = true) } ?: synced.suggestions
                chats[key] = synced.copy(rows = (history + synced.rows).distinctBy(Bubble::key), older = next,
                    activity = activity, suggestions = cards)
            } catch (e: Exception) { warn(e) } finally { loading.remove(key) }
        }
    }
    private fun cacheChat(data: ChatSnapshot) {
        val owner = account?.key ?: return
        if (engine != Engine.DEMO && prefs.optBoolean("offline", true))
            persistLazy(owner + "/history/" + data.thread.key) { data.cache() }
    }

    fun draft() = selected?.let { drafts[it.key] } ?: Draft()
    fun edit(value: Draft) { selected?.key?.let { updateDraft(it, value) } }
    private fun updateDraft(key: String, draft: Draft, immediate: Boolean = false) {
        val owner = account ?: return
        drafts[key] = draft
        draftWrites.remove(key)?.cancel()
        val name = owner.key + "/draft/" + key
        if (immediate) persist(name, if (draft.empty) null else draft.json())
        else draftWrites[key] = accountScope.launch {
            delay(250)
            draftWrites.remove(key)
            persist(name, if (draft.empty) null else draft.json())
        }
    }

    /** The phone book already reserved this call before invoking this callback. Store the
     * draft and receipt together before acknowledging insertion to the phone book. */
    internal suspend fun addPhoneDraft(value: com.hqbot.android.phone.PhoneDraft): Boolean {
        val target = selected ?: return false
        val access = phones.access() ?: return false
        if (nav.page != "phone-calls" || !access.writable || !access.foreground || access.owner != value.owner ||
            value.owner.demo || target.sid != value.owner.session || target.profile != value.owner.profile ||
            value.text.isBlank() || value.callId.isBlank() || target.key in transfers) return false
        val before = draft()
        val next = before.withPhoneDraft(value) ?: return false
        if (next == before) return true
        val name = value.owner.account + "/draft/" + target.key
        draftWrites.remove(target.key)?.cancel()
        drafts[target.key] = next
        storeWriter.drop(name)
        return try {
            withContext(io + kotlinx.coroutines.NonCancellable) { disk.saveChatRecord(name, next.json()) }
            true
        } catch (e: Exception) {
            if (account?.key == value.owner.account && drafts[target.key] == next) updateDraft(target.key, before)
            throw e
        }
    }

    private fun flushDrafts() {
        val owner = account ?: return
        draftWrites.forEach { (key, job) ->
            job.cancel()
            drafts[key]?.let { persist(owner.key + "/draft/" + key, if (it.empty) null else it.json()) }
        }
        draftWrites.clear()
    }

    fun libraryDraft(profile: String, sid: String, text: String) {
        if (readOnly || api?.readOnly == true || switching || credentialsForm || text.reservedReply()) {
            notice = "Check chat access before adding a draft."
            return
        }
        val bot = bots.firstOrNull { it.key == profile } ?: run { notice = "This Bot is no longer available."; return }
        if (sid.isNotEmpty() && engine != Engine.DEMO) {
            val target = threads.find { it.profile == profile && it.sid == sid } ?: chats[threadKey(profile, sid)]?.thread
            if (target == null || target.archived || target.protected || target.key in committingDeletes) {
                notice = "The source chat isn’t available. Reopen it from Sessions."
                return
            }
            if (target.key != selected?.key) openFromWork(target)
            if (target.key != selected?.key) return
        } else if (selected?.profile != profile) openFromWork(primaryThread(bot, threads))
        if (selected?.profile == profile) append(text)
    }

    fun append(text: String) = appendQuestion("", text)
    fun appendQuestion(tile: String, text: String) = appendReviewed(tile, text) {}
    fun appendReviewed(tile: String, text: String, after: () -> Unit) {
        if (selected == null) bot?.let(::openBot)
        val ref = selected ?: return
        showChat(ref)
        accountScope.launch {
            chatLoads[ref.key]?.join()
            if (selected?.key != ref.key) return@launch
            if (draft().uncertain || ref.key in transfers || sending[ref.key] == true ||
                selected?.let { it.archived || it.protected } == true) {
                notice = "Check the current draft and chat before adding text."
                return@launch
            }
            val old = draft()
            if (tile.isNotBlank() && old.empty && text.isNotBlank()) {
                favoriteQuestions[tile] = FavoriteQuestion(tile, ref.profile, old.input, text, ref.key)
            }
            edit(old.copy(text = listOf(old.text, text).filter { it.isNotBlank() }.joinToString("\n\n")))
            after()
        }
    }

    fun attach(files: List<FileContent>, text: String = "") = attachSources(files.map { item ->
        AttachmentSource(item.pick.name, item.pick.mime) { item.data.inputStream() }
    }, text)

    fun receiveShare(intent: android.content.Intent) {
        if (share != null || readingShare?.isActive == true) {
            notice = "Finish the current share before adding another."
            return
        }
        shareFailure = ""
        val reading = viewModelScope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            try {
                val opening = readShare(getApplication(), intent)
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                share = opening
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                notice = if (error is GatewayError) error.notice() else "Couldn’t read the shared items. Pick the files in HQ instead."
            } finally {
                if (readingShare === kotlinx.coroutines.currentCoroutineContext()[Job]) readingShare = null
            }
        }
        readingShare = reading
        reading.start()
    }

    fun dismissShare(opening: ShareDraft) {
        if (share === opening) { share = null; shareFailure = "" }
    }

    /** Commit the complete selection once. No attachment or partial text becomes visible while copying. */
    suspend fun insertShare(
        opening: ShareDraft, target: ShareTarget, selection: com.hqbot.android.sharein.ShareSelection,
        current: () -> Boolean
    ): Boolean {
        val owner = account ?: return false
        val generation = epoch
        val ref = target.thread
        val key = ref.key
        val staged = mutableListOf<Picked>()
        val store = AttachmentStore(disk, owner.key)
        val name = owner.key + "/draft/" + key
        val cap = prefs.fileLimit() * FILE_MB
        var committed = false
        fun allowed() = owner == account && generation == epoch && share === opening && !switching &&
            !credentialsForm && inForeground && !readOnly && current() && selection.recipient == target.recipient &&
            key !in deletingKeys && key !in transfers && sending[key] != true && unconfirmed.values.none { it.thread.key == key }
        if (!allowed()) return false
        shareFailure = ""
        try {
            val sources = opening.selected(selection)
            chatLoads[key]?.join()
            if (!allowed()) return false
            val diskDraft = if (drafts[key] == null) withContext(io) { disk.read(name)?.let(Draft::parse) } else null
            val original = drafts[key]
            val existing = original ?: diskDraft ?: Draft()
            if (!allowed() || existing.uncertain || (!existing.empty) != target.recipient.hasDraft) return false
            if (sources.size + existing.files.size > CHAT_FILE_COUNT)
                throw GatewayError("The draft can have up to $CHAT_FILE_COUNT files. Choose fewer items.")
            var remaining = if (owner.engine == Engine.HERMES) Int.MAX_VALUE else MAX_SELECTION - existing.files.sumOf { it.bytes }
            for (file in sources) {
                if (!allowed()) return false
                withContext(io) {
                    val added = store.stage(file, minOf(remaining, cap))
                    staged.add(added)
                    remaining -= added.bytes
                }
            }
            val next = existing.appendingShare(selection.text, staged)
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            if (!allowed() || original != drafts[key] || cap != prefs.fileLimit() * FILE_MB) return false
            draftWrites.remove(key)?.cancel()
            storeWriter.drop(name)
            return withContext(kotlinx.coroutines.NonCancellable) {
                try {
                    withContext(io) { disk.saveChatRecord(name, next.json()) }
                } catch (e: Exception) {
                    if (generation == epoch && owner == account && original != null && drafts[key] == original)
                        updateDraft(key, original, true)
                    throw e
                }
                committed = true
                if (owner == account && generation == epoch) {
                    val openNow = allowed()
                    drafts[key] = next
                    dismissShare(opening)
                    if (openNow) open(ref) else notice = "Draft saved. Open the selected chat to review it."
                }
                true
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (share === opening) shareFailure = if (error is GatewayError) error.notice()
                else "Couldn’t copy the selected items. Check file access or remove a file and try again."
            return committed
        } finally {
            if (!committed) withContext(io + kotlinx.coroutines.NonCancellable) { staged.forEach(store::forget) }
        }
    }

    fun askAboutPage(url: String, title: String) {
        if (selected == null) bot?.let(::openBot)
        val ref = selected ?: return
        showChat(ref)
        attachSources(emptyList(), askPageTitle(title), url)
    }

    suspend fun addMemo(session: MemoSession, data: ByteArray, mime: String): Boolean {
        if (!ownsMemo(session) || data.size !in 1..MAX_MEMO_BYTES || draft().uncertain || readOnly) return false
        if (draft().recording != null) {
            notice = "Send or remove the current voice memo before adding another."
            return false
        }
        val name = recordingName(mime)
        val before = draft().files
        val upload = attachSources(listOf(AttachmentSource(name, mime) { data.inputStream() }), recording = session)
            ?: return false
        try { upload.join() } catch (cancelled: CancellationException) {
            upload.cancel()
            throw cancelled
        }
        return ownsMemo(session) && draft().files != before && draft().files.lastOrNull()?.name == name
    }

    fun attachSources(files: List<AttachmentSource>, text: String = "", link: String? = null,
                      recording: MemoSession? = null, beforeCommit: (() -> Boolean)? = null): Job? {
        val owner = account ?: return null
        val ref = selected ?: return null
        val key = ref.key
        if (key in transfers || sending[key] == true) {
            notice = "Wait for the current transfer to finish."
            return null
        }
        val store = AttachmentStore(disk, owner.key)
        val limit = prefs.fileLimit() * FILE_MB
        val task = accountScope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            val staged = mutableListOf<Picked>()
            var saved = false
            try {
                chatLoads[key]?.join()
                val current = drafts[key] ?: Draft()
                if (current.files.size + files.size > CHAT_FILE_COUNT) throw GatewayError("Choose up to 16 files at a time.")
                var allowance = if (owner.engine == Engine.HERMES) Int.MAX_VALUE else MAX_SELECTION - current.files.sumOf { it.bytes }
                withContext(io) {
                    for ((index, source) in files.withIndex()) {
                        val pick = store.stage(source, minOf(limit, allowance)) { bytes ->
                            accountScope.launch {
                                if (account == owner && key in transfers)
                                    progress[key] = AttachmentProgress(source.name, index + 1, files.size, bytes)
                            }
                        }
                        staged += pick
                        allowance -= pick.bytes
                    }
                }
                if (account != owner || ref.profile !in bots.map(Bot::key)) return@launch
                val latest = drafts[key]?.editing() ?: Draft()
                if (latest.files != current.files || sending[key] == true) throw GatewayError("The draft changed. Choose the files again.")
                val links = if (link == null) latest.links else cleanLinks(latest.links + link)
                if (recording != null && (!ownsMemo(recording) || latest.uncertain || latest.recording != null || readOnly))
                    return@launch
                if (beforeCommit != null && !beforeCommit()) return@launch
                val memo = if (recording != null && owner.engine != Engine.OPENCLAW) DraftMemo(staged.single().id)
                    else latest.recording
                updateDraft(key, latest.copy(files = latest.files + staged, links = links, recording = memo,
                    text = listOf(latest.text, text).filter(String::isNotBlank).joinToString("\n\n")), true)
                saved = true
            } catch (e: Exception) {
                if (e is GatewayError || e is CancellationException) warn(e) else notice = "Couldn’t save the selected files on this device."
            } finally {
                if (account == owner) { progress.remove(key); transfers.remove(key) }
                if (!saved) withContext(io + kotlinx.coroutines.NonCancellable) { staged.forEach(store::forget) }
            }
        }
        transfers[key] = task
        task.start()
        return task
    }

    fun cancelTransfer(key: String) { transfers[key]?.cancel() }
    private fun discardAttachment(owner: String, pick: Picked) {
        viewModelScope.launch(io) {
            try { AttachmentStore(disk, owner).forget(pick) } catch (_: Exception) { /* Cleared on account removal. */ }
        }
    }

    fun detach(pick: Picked) {
        val ref = selected ?: return
        if (ref.key in transfers || sending[ref.key] == true || pick !in draft().files) return
        val current = draft().editing()
        updateDraft(ref.key, current.copy(files = current.files - pick,
            recording = current.recording?.takeUnless { it.matches(pick) }), true)
        if (unconfirmed.values.none { pick in it.draft.files }) discardAttachment(account!!.key, pick)
    }
    suspend fun missingFiles(owner: String, picks: List<Picked>): Set<String> = withContext(io) {
        val store = AttachmentStore(disk, owner)
        picks.filterNot(store::present).mapTo(mutableSetOf(), Picked::id)
    }

    /** Retry one explicit file grant. This never posts a prompt or resumes a pending send. */
    fun retryAttachment(pick: Picked) {
        val service = api as? HermesGateway ?: return
        val active = chat ?: return
        val ref = active.thread
        val key = ref.key
        val draft = drafts[key] ?: return
        val owner = account ?: return
        fun valid() = selected?.key == key && chat?.runtime == active.runtime && currentGateway(service) &&
            service === api && !switching && inForeground && !readOnly && !ref.protected && !ref.archived &&
            !ref.fresh && active.runtime.isNotEmpty() && sending[key] != true && loading[key] != true &&
            drafts[key] == draft && !draft.uncertain && draft.input !in unconfirmed &&
            service.transfers.recovery(active.runtime, draft, pick) == UploadRecovery.RETRY
        if (key in transfers || !valid()) return
        val scope = accountScope
        val task = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            val transfer = kotlinx.coroutines.currentCoroutineContext()[Job]!!
            try {
                if (missingFiles(owner.key, listOf(pick)).isNotEmpty()) {
                    notice = "This file is unavailable. Remove it and attach it again."
                    return@launch
                }
                if (!valid()) return@launch
                service.transfers.prepare(active, draft, listOf(pick), AttachmentStore(disk, owner.key),
                    progress = { amount ->
                        scope.launch { if (transfers[key] === transfer) progress[key] = amount }
                    }, read = ::file)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { if (account == owner) warn(error) }
            finally {
                if (transfers[key] === transfer) { transfers.remove(key); progress.remove(key) }
            }
        }
        transfers[key] = task
        task.start()
    }

    suspend fun file(pick: Picked): ByteArray {
        val owner = account ?: throw GatewayError()
        return withContext(io) { AttachmentStore(disk, owner.key).read(pick) }
    }

    private fun savePending(item: PendingSend) {
        val owner = account ?: return
        unconfirmed[item.id] = item
        persist(owner.key + "/unconfirmed", PendingSend.record(unconfirmed.values))
    }

    fun finishPending(item: PendingSend) {
        val owner = account ?: return
        val active = unconfirmed[item.id]
        if (active != null && active.thread.key != item.thread.key) return
        unconfirmed.remove(item.id)
        persist(owner.key + "/unconfirmed", PendingSend.record(unconfirmed.values))
        val key = item.thread.key
        val draft = drafts[key]
        if (draft?.input == item.id && draft.uncertain) {
            updateDraft(key, Draft(), true)
        } else if (draft == null) {
            val path = owner.key + "/draft/" + key
            storeWriter.barrier(path)
            accountScope.launch {
                withContext(io) {
                    val stored = disk.read(path)?.let(Draft::parse)
                    if (stored?.input == item.id && stored.uncertain) disk.saveChatRecord(path, null)
                }
            }
        }
        item.draft.files.filter { file -> drafts.values.none { file in it.files } && unconfirmed.values.none { file in it.draft.files } }
            .forEach { file ->
                accountScope.launch {
                    withContext(io) {
                        val stored = disk.read(owner.key + "/draft/" + key)?.let(Draft::parse)
                        if (stored == null || file !in stored.files) AttachmentStore(disk, owner.key).forget(file)
                    }
                }
            }
    }

    fun updateChatModel(key: String, model: ModelChoice) {
        chats[key]?.let { chats[key] = it.copy(model = model) }
    }

    fun pinChat(thread: ThreadRef, pinned: Boolean) {
        if (thread.fresh) return
        if (engine == Engine.DEMO || thread.hidden || thread.archived || thread.protected ||
            (engine == Engine.OPENCLAW && isMain(thread))) {
            setScoped("chatPins", thread.key, pinned)
            return
        }
        if (!online) {
            if (engine == Engine.HERMES && !readOnly && rememberFlag(thread, SessionFlag.PIN, pinned)) {
                setScoped("chatPins", thread.key, pinned)
                notice = "Pin saved here. HQ will check this chat when you reconnect."
            } else notice = "Reconnect to change this pin."
            return
        }
        if (hasOfflineFlag(thread, SessionFlag.PIN)) forgetFlag(thread, SessionFlag.PIN)
        change {
            val service = gateway(thread.profile)
            val updated = if (service is ClawGateway) service.pin(thread, pinned)
            else {
                try {
                    service.flagSession(thread, SessionFlag.PIN, pinned) {
                        currentGateway(service) && threads.none { it.key == thread.key && it.archived }
                    }
                } catch (e: GatewayError) {
                    if (!e.maintenanceRefused) throw e
                    setScoped("chatPins", thread.key, pinned)
                    notice = "This gateway can’t update pins right now. The change was saved on this device."
                    return@change
                }
                if (!currentGateway(service)) return@change
                (threads.firstOrNull { it.key == thread.key } ?: thread).copy(pinned = pinned)
            }
            setScoped("chatPins", thread.key, null)
            upsert(updated)
            chats[thread.key]?.let { chats[thread.key] = it.copy(thread = updated) }
            if (selected?.key == thread.key) selected = updated
        }
    }

    fun checkPending(item: PendingSend) {
        if (unconfirmed[item.id] != item || !online || reviewing[item.id] == true || sending[item.thread.key] == true) return
        reviewing[item.id] = true
        accountScope.launch {
            try {
                val transport = gateway(item.thread.profile)
                val confirmed = when (transport) {
                    is HermesGateway -> transport.checkDelivery(item)
                    is ClawGateway -> item.matches(transport.open(item.thread)) || transport.checkDelivery(item.thread, item.id)
                    else -> item.matches(transport.open(item.thread))
                }
                if (unconfirmed[item.id] != item) return@launch
                if (confirmed) {
                    finishPending(item)
                    notice = "The gateway received this message."
                    if (selected?.key == item.thread.key) loadChat(item.thread)
                } else notice = "Still unconfirmed. Check the original chat before retrying."
            } catch (e: Exception) { warn(e) }
            finally { reviewing.remove(item.id) }
        }
    }

    fun restorePending(item: PendingSend) {
        if (unconfirmed[item.id] != item) return
        if (com.hqbot.android.compare.isComparisonDecision(item.draft.text)) {
            notice = "Check delivery in the original conversation before reviewing another card."
            return
        }
        val thread = threads.find { it.key == item.thread.key } ?: item.thread
        if (thread.archived || bots.none { it.key == thread.profile }) return
        open(thread)
        accountScope.launch {
            chatLoads[thread.key]?.join()
            if (selected?.key != thread.key || unconfirmed[item.id] != item) return@launch
            val current = draft()
            if (!current.empty && current.input != item.id) {
                notice = "Your current draft is still here. The earlier copy stays in Unconfirmed messages."
            } else updateDraft(thread.key, item.draft, true)
        }
    }

    var exportFile: TranscriptFile? = null
    var exportRequest by mutableStateOf<ExportRequest?>(null)
    fun exportChat(command: String? = null) {
        val current = chat ?: return
        if (api == null || !online || current.thread.fresh) {
            notice = "Open a saved conversation to export it."
            return
        }
        val options = if (command == null) ExportOptions() else ExportOptions.parse(command) ?: run {
            notice = "Use /save [md|html|json] [filename] [redact]"
            return
        }
        exportRequest = ExportRequest(current, options, command?.let { draft().input })
    }

    private fun promoteDraft(original: ThreadRef, active: ChatSnapshot, pendingDraft: Draft) {
        val key = original.key
        check(!active.thread.fresh && active.thread.profile == original.profile)
        val nextKey = active.thread.key
        for (slot in conversationRoutes.filterValues { it.key == key }.keys) conversationRoutes[slot] = active.thread
        if (selected?.key == key) selected = active.thread
        updateDraft(nextKey, pendingDraft, true)
        updateDraft(key, Draft(), true)
        dropStream(key)
        faceSignals.drop(key)
        chats.remove(key)
        editPrefs {
            original.origin?.let { linkThread(it, active.thread) }
            if (key in browserTabs || prefs.child("browserWorkspaces").has(key)) {
                val source = webTabs(key)
                updateWebTabs(nextKey, source)
                updateWebTabs(key, null)
            }
            if (prefs.child(THREAD_BACKGROUNDS).has(key)) {
                val cover = Backdrop.read(prefs, BackgroundPlace.THREAD, key)
                applyLook(prefs.withBackdrop(BackgroundPlace.THREAD, nextKey, cover)
                    .withBackdrop(BackgroundPlace.THREAD, key, Backdrop("chats", 30)))
            }
            val choice = prefs.child("chatModels").optJSONObject(key)
            if (choice != null) {
                setScoped("chatModels", nextKey, choice)
                setScoped("chatModels", key, null)
            }
        }
        chats[nextKey] = active
        upsert(active.thread)
    }

    fun sampleArchive(profile: String, policy: ArchivePolicy) {
        if (engine != Engine.DEMO || api?.profile != profile) return
        setScoped(ARCHIVE_SETTINGS, profile, policy.json())
        val now = timeNow()
        for (thread in threads.toList()) {
            if (thread.profile != profile || !policy.eligible(thread, now) || isPinned(thread) ||
                isMain(thread) || !canDelete(thread) || drafts[thread.key]?.empty == false) continue
            val sampleChat = sample.chats[thread.key] ?: continue
            val archived = thread.copy(archived = true)
            sample.chats[thread.key] = sampleChat.copy(thread = archived)
            chats[thread.key]?.let { chats[thread.key] = it.copy(thread = archived) }
            if (selected?.key == thread.key) selected = archived
            upsert(archived)
        }
    }

    fun openFavoriteVoice(source: MobileGateway, target: Bot, memo: Boolean) {
        if (nav.page == "quick-actions") openBotVoice(source, target, memo)
    }

    fun openInfoVoice(target: Bot, memo: Boolean) {
        val source = api ?: return
        if (nav.page == "bot-info" && bot?.key == target.key && source.profile == target.key)
            openBotVoice(source, target, memo)
    }

    /** Restore the selected Bot's own draft before presenting controls. Opening never starts audio. */
    private fun openBotVoice(source: MobileGateway, target: Bot, memo: Boolean) {
        if (source !== api || !currentGateway(source) ||
            !inForeground || switching || credentialsForm || engine == Engine.OPENCLAW || readOnly) {
            notice = "Check the Bot and connection before opening voice controls."
            return
        }
        val bot = shortcutRoster(bots, prefs).singleOrNull { it.key == target.key } ?: return
        val ref = bot.primaryChat.takeIf { it.isNotBlank() }?.let { sid ->
            val candidates = threads.filter { it.profile == bot.key && it.sid == sid }
            if (candidates.size > 1) null else primaryThread(bot, candidates).takeIf { it.supportsVoice(bot) }
        }
        if (ref == null || ref.key in deletingKeys || ref.key in transfers || sending[ref.key] == true) {
            notice = "Open this Bot’s chat to check its availability."
            return
        }
        open(ref)
        val opened = nav
        val owner = account
        accountScope.launch {
            chatLoads[ref.key]?.join()
            if (owner != account || !currentGateway(source) || selected?.key != ref.key || nav != opened ||
                nav.page != "conversation" || switching || credentialsForm || !inForeground || readOnly) return@launch
            val active = chat
            if (active == null || active.thread.key != ref.key || !active.thread.supportsVoice(this@HqModel.bot) ||
                api?.profile != ref.profile || loading[ref.key] == true || sending[ref.key] == true) {
                notice = "Check this chat before opening voice controls."
            } else if (memo) memoFor = ref.key else prepareCall()
        }
    }

    fun prepareCall() {
        if (readOnly) { notice = READ_ONLY_MESSAGE; return }
        val ref = selected ?: return
        if (!canOfferCall(ref) || nav.page != "conversation" ||
            sending[ref.key] == true || loading[ref.key] == true || changing) return
        if (!ref.fresh) { navigate("call"); return }
        val saved = draft()
        if (ref.origin != null || ref.planChat != null) { notice = "Send the first message in this thread before calling."; return }
        loading[ref.key] = true
        accountScope.launch {
            try {
                val transport = gateway(ref.profile)
                val active = openNewChat(transport, ref, Draft(title = saved.title, input = saved.input))
                val show = nav.page == "conversation" && selected?.key == ref.key && inForeground
                promoteDraft(ref, active, drafts[ref.key] ?: saved)
                if (show) { api = transport; navigate("call") }
            } catch (e: Exception) { warn(e) }
            finally { loading.remove(ref.key) }
        }
    }

    private fun callVisible(transport: MobileGateway, chat: ChatSnapshot): Boolean = inForeground ||
        com.hqbot.android.calls.OngoingVoice.active?.allowsDelivery(
            transport, chat.thread.sid, android.os.SystemClock.elapsedRealtime()) == true

    fun voiceTurn(transport: MobileGateway, key: String, words: String) {
        val active = chat ?: throw GatewayError()
        if (!online || api !== transport || transport.accountId != account?.key || active.thread.key != key ||
            !callVisible(transport, active) || nav.page != "call" || active.running || active.voiceBlocked(bot) || active.questions.isNotEmpty() ||
            transport.profile != active.thread.profile || sending[key] == true || loading[key] == true || changing ||
            words.isBlank() || words.length > 10000 || unconfirmed.values.any { it.thread.key == key }) throw GatewayError()
        send(Draft(text = words, voice = true))
    }

    fun send(spoken: Draft? = null) = submitMessage(spoken, null)

    internal fun sendHeldMemo(stillCurrent: () -> Boolean) {
        if (stillCurrent()) submitMessage(null, null, release = stillCurrent)
    }

    fun askHere(request: FavoriteSend): Boolean {
        if (!request.allowed(this) || sending[request.target.key] == true ||
            request.draft.text.isBlank() || request.draft.text.trimStart().startsWith("/") ||
            request.draft.text.trim().reservedReply() || request.draft.input in unconfirmed) return false
        val tile = request.tile
        if (tile.kind in com.hqbot.android.quick.asks)
            favoriteQuestions[tile.id] = FavoriteQuestion(tile.id, tile.bot, request.draft.input,
            request.draft.text, request.target.key, direct = true)
        submitMessage(null, request)
        return sending[request.target.key] == true
    }

    fun sendComparison(request: ComparisonSend): Boolean {
        val key = selected?.key ?: return false
        if (!request.allowed(this) || sending[key] == true || request.draft.input in unconfirmed) return false
        submitMessage(null, null, request)
        return sending[key] == true
    }

    fun sendPage(request: PageSend): Boolean {
        val key = request.pointer.chatKey
        if (sending[key] == true || request.draft.input in unconfirmed || !request.begin(this)) return false
        submitMessage(null, null, page = request)
        if (sending[key] != true && request.state == PageDelivery.CHECKING) request.finish(false, false)
        return request.state in listOf(PageDelivery.CHECKING, PageDelivery.SENT, PageDelivery.UNCONFIRMED)
    }

    private fun submitMessage(spoken: Draft?, favorite: FavoriteSend?, comparison: ComparisonSend? = null,
                              page: PageSend? = null, release: (() -> Boolean)? = null) {
        if (readOnly) { notice = READ_ONLY_MESSAGE; return }
        val liveVoice = realtimeTurn?.takeIf { it.draft === spoken }
        val fromComposer = spoken == null && favorite == null && comparison == null && page == null
        val original = favorite?.target ?: selected ?: return
        val pendingDraft = page?.draft ?: comparison?.draft ?: favorite?.draft ?: spoken ?: drafts[original.key] ?: return
        val command = pendingDraft.text.trim()
        if (comparison == null && command.reservedReply()) {
            notice = REVIEW_CARD_NOTICE
            return
        }
        if (fromComposer && (command == "/save" || command.startsWith("/save "))) {
            if (pendingDraft.files.isNotEmpty() || pendingDraft.links.isNotEmpty() || pendingDraft.quote.isNotEmpty()) notice = "Remove the attachments or reply before exporting."
            else exportChat(command.removePrefix("/save"))
            return
        }
        val origin = original.origin ?: threadLinks().firstOrNull { it.key == original.key }?.anchor
        if (favorite != null && origin != null) { notice = "Open the original Bot Chat to send this question."; return }
        val seed = if (origin != null && (original.fresh || chat?.rows?.isEmpty() == true)) {
            val parent = chats[threadKey(original.profile, origin.parentId)]
            if (parent == null) { notice = "Open the parent conversation before sending in this thread."; return }
            ThreadSeed.rows(parent, origin)
        } else emptyList()
        val draft = pendingDraft.copy(seed = seed)
        val mode = prefs.replyMode(engine == Engine.OPENCLAW, draft)
        val correction = if (favorite == null && comparison == null && page == null) ReplyTarget.forChat(chats[original.key], draft, mode) else null
        val targetTransport = sockets[original.profile]
        val clawBusy = engine == Engine.OPENCLAW && chats[original.key]?.running == true
        val clawRun = if (clawBusy) (targetTransport as? ClawGateway)?.currentRunId(chats[original.key]!!.runtime) else null
        if (clawBusy && (clawRun == null || chats[original.key]?.canCorrect(draft) != true)) {
            notice = "Use a plain text follow-up or wait for this OpenClaw reply to finish."
            return
        }
        if (!online || !draft.canSend || original.key in transfers || loading[original.key] == true || sending[original.key] == true) return
        val owner = account ?: return
        sending[original.key] = true
        accountScope.launch {
            var key = original.key
            var clawTransport: ClawGateway? = null
            var activeRuntime = ""
            var pendingEntry: PendingSend? = null
            var pendingExisted = false
            var submitting = false
            var acceptedRequest = false
            try {
                val transport = gateway(original.profile)
                if (favorite != null && (!favorite.allowed(this@HqModel) || transport !is HermesGateway))
                    throw GatewayError("The Bot Chat changed. Review the question again.")
                if (comparison != null && (transport !is HermesGateway || !comparison.allowed(this@HqModel))) {
                    throw GatewayError("The conversation changed. Review the card again.")
                }
                clawTransport = transport as? ClawGateway
                if (draft.files.isNotEmpty()) {
                    val unavailable = missingFiles(owner.key, draft.files)
                    val missing = draft.files.indexOfFirst { it.id in unavailable }
                    if (missing >= 0) throw GatewayError("Attachment " + (missing + 1) +
                        " is unavailable. Remove it or attach it again. Your other files are still here.")
                    if (account != owner || !currentGateway(transport) || fromComposer && drafts[key] != pendingDraft)
                        throw GatewayError("Your chat changed. Check the draft before sending.")
                }
                var active = chats[key] ?: ChatSnapshot(original, "")
                verifyPlanOwner(original, transport)
                if (original.fresh) {
                    active = linkPlanThread(original, transport, openNewChat(transport, original, draft))
                    promoteDraft(original, active, pendingDraft)
                    key = active.thread.key
                    sending[key] = true
                } else if (active.runtime.isEmpty()) {
                    active = transport.open(original)
                    chats[key] = active
                }
                activeRuntime = active.runtime
                if (release != null && !release()) throw GatewayError("The conversation changed. Review your voice memo.")
                val files = if (transport is HermesGateway) emptyList() else draft.files.map { FileContent(it, file(it)) }
                val prepared = if (transport is HermesGateway) {
                    val task = kotlinx.coroutines.currentCoroutineContext()[Job]!!
                    if (draft.files.isNotEmpty()) transfers[key] = task
                    val supervisor = accountScope
                    try {
                        transport.transfers.prepare(active, draft, draft.files, AttachmentStore(disk, owner.key),
                            progress = { amount ->
                                supervisor.launch { if (transfers[key] === task) progress[key] = amount }
                            }, read = ::file)
                    } finally {
                        if (transfers[key] === task) { transfers.remove(key); progress.remove(key) }
                    }
                } else null
                if (account != owner || !online || !currentGateway(transport) ||
                    (fromComposer && drafts[key] != pendingDraft)) throw GatewayError("The chat changed. Review your draft before sending.")
                val model = ModelChoice.parse(prefs.child("chatModels").child(key))
                val latest = chats[key] ?: active
                if (latest.runtime != active.runtime || sockets[original.profile] !== transport) throw GatewayError("Reopen the conversation before sending.")
                activeRuntime = latest.runtime
                val previous = unconfirmed[pendingDraft.input]
                val supportsGuide = comparison == null && transport is HermesGateway && transport.authority && !transport.replySurface
                val guidance = when {
                    previous != null && previous.guidanceHash.isNotEmpty() -> {
                        val eligible = supportsGuide && latest.acceptsGuidance(draft.copy(uncertain = false), ReplyMode.AUTO)
                        val retry = if (eligible) withContext(io) { previous.retryGuidance(autoInstructions, draft) } else null
                        retry ?: throw GatewayError("The original message settings changed. Check the chat before sending again.")
                    }
                    previous == null && supportsGuide && latest.acceptsGuidance(draft, mode) -> {
                        val started = digest(key) in prefs.namesOf(GUIDANCE_STARTS)
                        withContext(io) { guidancePrefix(autoInstructions, draft.text, started) }
                    }
                    else -> null
                }
                val guidanceHash = if (guidance == null) "" else withContext(io) { digest(guidance) }
                if (fromComposer && drafts[key] != pendingDraft) throw GatewayError("Your draft changed. Review it before sending.")
                val pending = comparison?.recovery ?: pendingDraft.copy(uncertain = true)
                if (previous != unconfirmed[pending.input]) throw GatewayError("This message’s delivery status changed.")
                val entry = previous ?: PendingSend(latest.thread, pending,
                    after = latest.rows.mapNotNull(Bubble::rowId).maxOrNull() ?: 0, guidanceHash = guidanceHash)
                pendingExisted = entry.id in unconfirmed
                pendingEntry = entry
                if (fromComposer) updateDraft(key, pending, true)
                unconfirmed[entry.id] = entry
                val record = PendingSend.record(unconfirmed.values)
                if (fromComposer) storeWriter.drop(owner.key + "/draft/" + key)
                storeWriter.drop(owner.key + "/unconfirmed")
                withContext(io) {
                    if (fromComposer) disk.saveChatRecord(owner.key + "/draft/" + key, pending.json())
                    disk.write(owner.key + "/unconfirmed", record)
                }
                liveVoice?.verify(this@HqModel, transport, latest, draft)
                if (release != null && !release()) throw GatewayError("The conversation changed. Review your voice memo.")
                page?.verify(this@HqModel)
                comparison?.verify(this@HqModel)
                if (favorite != null && (chats[key] !== latest || latest.runtime.isBlank() ||
                        !favorite.allowed(this@HqModel, latest))) {
                    finishPending(entry)
                    throw GatewayError("The Bot Chat changed. Nothing was sent.")
                }
                if (spoken != null && (!callVisible(transport, latest) || !online || nav.page != "call" || api !== transport ||
                    chat != latest || latest.voiceBlocked(bot) || latest.running || latest.questions.isNotEmpty())) {
                    finishPending(entry)
                    throw GatewayError("The call changed. Nothing was sent.")
                }
                if (!currentGateway(transport) || chats[key]?.runtime != latest.runtime) throw GatewayError("Reopen this conversation before sending.")
                if (correction != null && transport is HermesGateway && transport.authority && !pendingExisted) {
                    val result = correctCurrentReply(correction, draft, {
                        chats[key]?.takeIf { account == owner && transport === targetTransport && currentGateway(transport) }
                    }) { method, params ->
                        submitting = true
                        transport.rpc(method, params)
                    }
                    when (result) {
                        Correction.STEERED, Correction.SCHEDULED -> {
                            if (account == owner) {
                                finishPending(entry)
                                notice = if (result == Correction.SCHEDULED) "Queued after this reply." else "Sent to the current reply."
                            }
                            return@launch
                        }
                        Correction.UNKNOWN -> {
                            if (account == owner) notice = "Delivery unconfirmed. Check the chat before sending again."
                            return@launch
                        }
                        Correction.CHANGED -> {
                            submitting = false
                            throw GatewayError("The reply changed. Your draft is still here.")
                        }
                        Correction.REFUSED -> submitting = false
                    }
                }
                // Notifications are optional. A denied or unavailable service cannot fail a send.
                if (fromComposer) runCatching { replyTransfers.begin(latest) }
                submitting = true
                val receipt = when {
                    transport is HermesGateway && prepared != null -> transport.submit(latest, draft, prepared, model, guidance, comparison, liveVoice)
                    transport is DemoGateway && latest.running -> {
                        submitting = false
                        transport.followUp(latest, draft, mode)
                    }
                    transport is ClawGateway && clawRun != null -> {
                        if (transport !== targetTransport) throw statusError(409)
                        transport.followUp(latest, draft, clawRun, mode)
                    }
                    else -> transport.post(latest, draft, files, model)
                }
                if (account != owner) return@launch
                liveVoice?.admitted(receipt)
                if (guidance != null && guidanceStarts.submit(key, receipt)) rememberGuidance(key)
                if (receipt.status == "steered" || receipt.status == "scheduled") {
                    finishPending(entry)
                    acceptedRequest = true
                    favorite?.confirmed(this@HqModel, receipt.status == "scheduled")
                    notice = if (receipt.status == "scheduled") "Queued after this reply." else "Sent to the current reply."
                    return@launch
                }
                if (receipt.status == "unknown") {
                    savePending(entry.copy(admission = receipt.admission))
                    notice = "Delivery unconfirmed. Review the message in Sessions."
                    return@launch
                }
                flushStream(key)
                val posted = chats[key] ?: latest
                val links = draft.linkMedia()
                val rendered = comparison?.presentation?.label ?: draft.renderedText()
                val content = (listOf(rendered) + links.map { it.name } + draft.files.filterNot { draft.recording?.matches(it) == true }.map { it.name }).filter { it.isNotBlank() }.joinToString("\n")
                val media = if (transport is DemoGateway) transport.media(files, draft.recording)
                    else prepared?.files?.mapNotNull { file ->
                        file.asMedia()?.copy(recorded = draft.recording?.matches(file.pick) == true)
                    }.orEmpty()
                val row = Bubble(draft.input, "user", if (media.size == draft.files.size) rendered else content,
                    timeNow(), inputId = "hq-" + draft.input, quote = draft.quote, rowId = receipt.userRowId, admission = receipt.admission, media = media + links,
                    comparisonReply = comparison?.presentation?.reply,
                    protectedTurn = comparison != null || draft.voice || draft.seed.isNotEmpty())
                val reference = posted.thread.copy(preview = content, updated = timeNow(), title =
                    posted.thread.title.takeUnless { it == "New chat" } ?: draft.title.ifBlank { content.take(42) })
                val queued = receipt.status == "queued" && receipt.admission !in posted.transitioned
                val rows = if (queued || posted.rows.any { it.inputId == row.inputId ||
                    receipt.admission.isNotBlank() && it.role == "user" && it.admission == receipt.admission }) posted.rows
                    else latest.rows + row + posted.rows.drop(latest.rows.size)
                val updatedModel = clawTransport?.currentModel(latest.runtime) ?: posted.model
                val activeRunId = clawTransport?.currentRunId(latest.runtime)
                val next = posted.copy(thread = reference, rows = rows, model = updatedModel,
                    // A reply can arrive before its admission. Keep live frames from that
                    // turn, but never append new deltas to a previously settled answer.
                    stream = posted.stream?.takeUnless { !queued && it.sealed && it === latest.stream },
                    running = resolvePostRunning(posted, latest, receipt, activeRunId),
                    recovered = if (queued) posted.recovered else null,
                    activeAdmission = if (receipt.status == "started" && posted == latest) receipt.admission else posted.activeAdmission,
                    generation = maxOf(posted.generation, receipt.generation),
                    queue = if (queued && posted.queue.none { it.key == receipt.admission }) posted.queue +
                        Queued(receipt.admission, content, posted.generation, inputId = row.inputId,
                            comparisonReply = row.comparisonReply) else posted.queue)
                faceSignals.restored(next)
                chats[key] = next
                if (selected?.key == key) selected = reference
                upsert(reference)
                if (selected?.key == key && focused) playChatSound(reply = false)
                cacheChat(next)
                finishPending(entry)
                acceptedRequest = true
                favorite?.confirmed(this@HqModel, queued)
                comparison?.admitted(this@HqModel, receipt)
            } catch (e: Exception) {
                if (account == owner && (!submitting || clawTransport != null)) {
                    if (clawTransport != null && activeRuntime.isNotEmpty()) {
                        clawTransport.currentModel(activeRuntime)?.let { updateChatModel(key, it) }
                    }
                    val entry = pendingEntry
                    if (entry != null && !pendingExisted &&
                        (e !is CancellationException || e is kotlinx.coroutines.TimeoutCancellationException)) {
                        unconfirmed.remove(entry.id)
                        persist(owner.key + "/unconfirmed", PendingSend.record(unconfirmed.values))
                        if (fromComposer) updateDraft(key, pendingDraft.copy(uncertain = false), true)
                    }
                }
                warn(e)
            }
            finally {
                sending.remove(original.key)
                sending.remove(key)
                page?.finish(acceptedRequest, page.draft.input in unconfirmed)
                if (!acceptedRequest) favorite?.onResult?.invoke(false)
            }
        }
    }

    fun answer(question: Question, value: String, reason: String = "") {
        if (readOnly) { notice = READ_ONLY_MESSAGE; return }
        val active = chat ?: return
        if (question !in active.questions || answering[question.id] == true || !online) return
        if (question.expired() || question.readOnly || question.session != active.runtime ||
            (question.generation >= 0 && active.generation != question.generation)) {
            activeQuestion = null
            notice = "This request has expired or changed."
            return
        }
        val transport = sockets[active.thread.profile] ?: return
        answering[question.id] = true
        accountScope.launch {
            try {
                if (reason.isBlank()) transport.answer(active, question, value)
                else if (transport is HermesGateway) transport.answer(active, question, value, reason)
                else throw GatewayError("This connection does not accept a reason.")
                val latest = chats[active.thread.key] ?: return@launch
                val next = latest.copy(questions = latest.questions - question)
                clarifications.reconcile(next)
                chats[active.thread.key] = next
                alerts.questionsChanged(latest, next)
                if (activeQuestion == question) activeQuestion = null
            } catch (error: Exception) { warn(error) }
            finally { answering.remove(question.id) }
        }
    }

    fun interrupt() {
        if (readOnly) { notice = READ_ONLY_MESSAGE; return }
        val active = chat ?: return
        returnRead?.cancel()
        accountScope.launch {
            try { gateway(active.thread.profile).stop(active) }
            catch (e: Exception) { warn(e) }
        }
    }

    internal fun streamingText(chatKey: String, bubbleKey: String, fallback: String): String {
        val slot = liveStreams.getOrPut(chatKey) { LiveStreamText() }
        return if (slot.bubbleKey == bubbleKey) slot.text else fallback
    }

    private fun scheduleStreamFlush(pending: LiveReplyBuffer) {
        if (pending.flushJob?.isActive == true) return
        pending.flushJob = accountScope.launch {
            delay(STREAM_COALESCE_MS)
            if (pendingStreams[pending.chatKey] !== pending) return@launch
            pending.flushJob = null
            if (!inForeground && !needsBackgroundConnection()) return@launch
            val visible = pending.projectVisible()
            if (visible.isBlank()) {
                flushStream(pending.chatKey, clearSlot = true)
            } else {
                liveStreams.getOrPut(pending.chatKey) { LiveStreamText() }.update(pending.key, visible)
            }
        }
    }

    private fun flushStream(key: String, clearSlot: Boolean = false) {
        val pending = pendingStreams.remove(key) ?: return
        pending.flushJob?.cancel()
        pending.flushJob = null
        val current = chats[key]
        if (current != null && current.stream?.key == pending.key) {
            chats[key] = pending.commitInto(current)
        }
        if (clearSlot) liveStreams[key]?.clear()
    }

    private fun dropStream(key: String) {
        pendingStreams.remove(key)?.flushJob?.cancel()
        liveStreams[key]?.clear()
    }

    private fun clearAllStreams() {
        pendingStreams.values.forEach { it.flushJob?.cancel() }
        pendingStreams.clear()
        liveStreams.values.forEach { it.clear() }
        liveStreams.clear()
    }

    private fun onEvent(profile: String, event: GatewayEvent) {
        if (event.name == "groups.changed" && engine == Engine.HERMES) {
            if (!event.replayed) sockets[profile]?.let { roomInbox.changed(it, event.payload) }
            return
        }
        if (event.name == "cron.changed" && engine == Engine.HERMES) {
            // The owning socket has already been checked. The event is only an
            // invalidation, never a source of job content or permission changes.
            scheduleRevision++
            return
        }
        if (event.name in TASKS_CHANGED && engine == Engine.HERMES) {
            // An invalidation only: the list is read again before any reminder is set.
            requestDeadlineRefresh()
            return
        }
        if (event.name == "request.cancel") pageTools.withdraw(account?.key.orEmpty(), profile, event.session, event.payload.text("id"))
        if (event.name == "preview.read" || event.name == "preview.act") {
            val request = event.rpcId ?: return
            val source = sockets[profile] as? HermesGateway ?: return
            val active = chat
            fun valid() = active != null && active.thread.profile == profile && source === api && currentGateway(source) &&
                !source.readOnly && !switching && inForeground && nav.page == "browser" &&
                selected?.key == active.thread.key && chat?.runtime == active.runtime && chat?.generation == active.generation
            fun reply(result: JSONObject?) {
                try { source.respondToPage(request, result?.takeIf { valid() }) }
                catch (_: Exception) { if (result != null && valid()) notice = "Couldn’t answer the page request. Reopen the Browser." }
            }
            if (active == null || !valid() || !pageTools.offer(source.accountId, profile, active.thread.key,
                    active.runtime, active.generation, event, ::reply)) reply(null)
            return
        }
        if (alerts.credit(profile, event)) return
        val initialActive = chats.values.firstOrNull { it.thread.profile == profile && it.runtime.isNotBlank() &&
            (it.runtime == event.session || it.thread.sid == event.session) }
        if (initialActive == null) {
            if (event.name in listOf("message.complete", "session.created", "session.changed", "profiles.changed")) refreshRoster()
            return
        }
        val key = initialActive.thread.key
        if (sideDesk.event(initialActive, event)) return
        revisionFrames[key]?.let { events ->
            if (events.size < 512) events += event
            else if (events.size == 512) events += GatewayEvent("session.replay_gap", initialActive.runtime, obj())
            return
        }
        if (event.name == "session.replay_gap" || event.payload.text("replay_epoch").let {
            it.isNotEmpty() && initialActive.replayEpoch.isNotEmpty() && it != initialActive.replayEpoch
        }) {
            dropStream(key)
            if (initialActive.nextPrompt != null) chats[key] = initialActive.copy(nextPrompt = null)
            realtimeTurn?.reply?.gap(initialActive)
            screens.clearChat(key)
            faceSignals.drop(key)
            if (sending[key] != true) loadChat(initialActive.thread)
            return
        }
        // Coalesce high-frequency streaming deltas in a StringBuilder and flush narrow per-session text at ~25fps
        // without mutating structural `chats[key]` on every token.
        if (realtimeTurn == null && (event.name == "message.delta" || event.name == "message.replace")) {
            val pending = pendingStreams[key]
            if (pending != null && pending.canCoalesce(initialActive, event)) {
                if (pending.append(event) && (inForeground || needsBackgroundConnection())) {
                    scheduleStreamFlush(pending)
                }
                return
            }
        }
        flushStream(key)
        val active = chats[key] ?: initialActive
        var next = active.consume(event, hermes = engine == Engine.HERMES)
        if (next === active) return
        if (next.rows === active.rows && next.generation == active.generation && active.recovered?.covers(event) == true) {
            chats[key] = next
            return
        }
        if (event.name in setOf("turn.started", "message.start") &&
            guidanceStarts.started(key, event.payload.text("admission_id"))) rememberGuidance(key)
        var duplicate = false
        if (event.name == "message.complete" && !next.running) {
            // The refreshed history can lag a completion, or store it under a new row id.
            // Retain just an opaque identity across resumes on this account.
            val run = event.payload.text("run_id", "row_id", "admission_id").ifEmpty { event.payload.finalRowId()?.toString().orEmpty() }
            if (run.isNotEmpty()) {
                val marker = digest(JSONArray(listOf(key, next.runtime, next.replayEpoch, next.generation, run)).toString())
                duplicate = !receivedTurns.add(marker)
                if (receivedTurns.size > 384) receivedTurns.remove(receivedTurns.first())
            }
            if (duplicate && active.running) {
                chats[key] = active.copy(sequence = next.sequence)
                return
            }
        }
        if (event.name == "message.complete" && next.rows === active.rows &&
            next.generation == active.generation && active.alreadyCompleted(event.payload)) {
            chats[key] = next
            return
        }
        if (!duplicate) realtimeTurn?.reply?.event(active, next, event)
        if (!duplicate) faceSignals.accept(active, next, event)
        screens.update(next, event)
        if (!event.replayed) alerts.processClosed(next, event, sockets[profile])
        if (active.questions != next.questions || active.generation != next.generation) clarifications.reconcile(next)
        alerts.questionsChanged(active, next)
        if (event.name == "message.complete" && next.running && active.running) {
            chats[key] = next
            return
        }
        var reading: AudibleReply? = null
        if (event.name in setOf("message.complete", "turn.complete", "turn.interrupted", "error", "turn.error")) {
            if (duplicate || event.replayed || event.name == "turn.complete" && !active.running && active.rows.none { it.partial }) {
                // History recovery updates the transcript. Only a live delivery can sound or mark it unread.
                cacheChat(next)
            } else if (event.name == "message.complete") {
                val completed = completedRunVisible(active, next, event)
                if (completed != null) {
                    val unread = !focused || selected?.key != key
                    val preview = completed.text.ifBlank { completed.media.firstOrNull()?.name ?: "Review options in chat" }
                    // A report may still notify, but one that asks nothing leaves the chat as it was.
                    val report = next.rows.lastOrNull { it.role == "user" }?.let { quietUpdate(it.text) } == true &&
                        !completed.text.contains('?') && !completed.text.contains('？')
                    next = next.copy(thread = next.thread.copy(updated = timeNow(), preview = preview,
                        unread = unread && (!report || next.thread.unread)))
                    upsert(next.thread)
                    if (unread) alerts.post(next.thread, AlertSignal.turn(event, next)) else {
                        playChatSound(reply = true)
                        if (nav.page == "conversation" && prefs.optBoolean(READ_REPLIES))
                            reading = account?.key?.let { audibleCompletion(it, active, next, event, completed) }
                    }
                }
                cacheChat(next)
            } else if (event.name == "turn.interrupted" || event.name == "turn.error") {
                val unread = !focused || selected?.key != key
                val completed = completedRunVisible(active, next, event)
                if (completed != null) {
                    val preview = completed.text.ifBlank { completed.media.firstOrNull()?.name ?: "Review options in chat" }
                    next = next.copy(thread = next.thread.copy(updated = timeNow(), preview = preview, unread = unread))
                    upsert(next.thread)
                }
                cacheChat(next)
                if (event.name == "turn.error") {
                    if (unread) alerts.post(next.thread, AlertSignal.turn(event, next, failed = true))
                    else notice = event.payload.text("error").ifBlank { "The Bot couldn’t finish this reply. Review the chat and try again." }
                }
            } else {
                val unread = !focused || selected?.key != key
                val text = next.rows.lastOrNull { it.role == "assistant" }?.text ?: next.thread.preview
                next = next.copy(thread = next.thread.copy(updated = timeNow(), preview = text, unread = unread))
                upsert(next.thread)
                cacheChat(next)
                if (event.name == "error") {
                    if (unread) alerts.post(next.thread, AlertSignal.turn(event, next, failed = true))
                    else notice = event.payload.text("error").ifBlank { "The Bot couldn’t finish this reply. Review the chat and try again." }
                }
            }
        }
        chats[key] = next
        val nextStream = next.stream
        val tail = next.rows.lastOrNull()
        if (realtimeTurn == null && (event.name == "message.delta" || event.name == "message.replace") &&
            next.running && nextStream != null && !nextStream.sealed && next.providerWait == null &&
            tail != null && tail.role == "assistant" && tail.partial && tail.key == nextStream.key) {
            liveStreams.getOrPut(key) { LiveStreamText() }.update(nextStream.key, tail.text)
            pendingStreams[key] = LiveReplyBuffer(
                chatKey = key,
                key = nextStream.key,
                run = nextStream.run,
                segment = nextStream.segment,
                start = nextStream.start,
                initialSource = nextStream.source,
                incomplete = nextStream.incomplete,
                sequence = next.sequence,
                replayEpoch = next.replayEpoch,
                lastVisible = tail.text,
            )
        } else if (!next.running || nextStream == null || nextStream.sealed) {
            dropStream(key)
        }
        if (engine == Engine.HERMES && event.name == "message.complete" && !next.running &&
            selected?.key == key && active.voiceRecordNotice(event.payload)) startReturnRead()
        reading?.let(audibleReplies::tryEmit)
        if (key in reloadTurns && !next.running && next.questions.isEmpty() && next.queue.isEmpty() && sending[key] != true) {
            reloadTurns.remove(key)
            loadChat(next.thread)
        }
        if (activeQuestion?.let { it !in next.questions && selected?.key == key } == true) activeQuestion = null
    }

    val audibleReplies = kotlinx.coroutines.flow.MutableSharedFlow<AudibleReply>(
        extraBufferCapacity = 1, onBufferOverflow = kotlinx.coroutines.channels.BufferOverflow.DROP_OLDEST)
    val feedback = kotlinx.coroutines.flow.MutableSharedFlow<ChatCue>(extraBufferCapacity = 3)
    fun playChatSound(reply: Boolean, preview: Boolean = false) {
        val owner = account?.key ?: return
        if (!inForeground || nav.page !in setOf("conversation", "sounds") || activeMemo != null || dictating) return
        feedback.tryEmit(ChatCue(owner, nav.page, prefs.completionSound(), reply, preview, selected?.key))
    }

    private fun upsert(ref: ThreadRef) {
        threads = (listOf(ref) + threads.filterNot { it.key == ref.key }).sortedByDescending { it.updated }
        saveRoster()
    }

    private var rosterJob: Job? = null
    private fun refreshRoster() {
        rosterDirty = true
        if (!inForeground) return
        if (rosterJob?.isActive == true) return
        rosterJob = accountScope.launch {
            try {
                delay(450)
                while (rosterDirty && inForeground) {
                    rosterDirty = false
                    try {
                        val primary = gateway(defaultProfile())
                        applyRoster(primary, primary.bots())
                        val (list, partial) = if (primary is ClawGateway) primary.syncSessions(threads) else primary.sessions() to emptyList()
                        threads = mergeThreads(list)
                        if (primary is HermesGateway) reconcileOfflineFlags(primary, list)
                        if (partial.isNotEmpty()) notice = "Couldn’t refresh chats for ${partial.joinToString(", ")}. Showing saved chats."
                        sync?.schedule()
                        saveRoster()
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) { warn(e) }
                    if (rosterDirty && inForeground) delay(450)
                }
            } finally {
                if (rosterJob === kotlin.coroutines.coroutineContext[Job]) rosterJob = null
            }
        }
    }

    fun warn(e: Throwable) {
        diagnosticLog.failure(e)
        if (e !is CancellationException || e is kotlinx.coroutines.TimeoutCancellationException) notice = e.notice()
    }
    override fun onCleared() {
        linked.reset()
        faceSignals.reset()
        clarifications.clear()
        instructionBook?.close()
        replyTransfers.end()
        phones.replace(null)
        pool.close()
        cardMemory.clear()
        discardPicker()
        flushDrafts()
        clearAllStreams()
        planHub.reset()
        avatarCache.clear()
        backgroundPauseJob?.cancel()
        accountScope.cancel()
        http?.retire()
        clearPairing()
        claw?.close()
        sockets.values.forEach { it.close() }
        sample.release()
        super.onCleared()
    }
    // Dispatchers.Main.immediate may enter activate() synchronously for a linked workspace.
    // Keep startup after every state delegate, even when no directory read is needed.
    init { restoreWorkspace() }

    companion object { const val MAX_SELECTION = 10 * 1024 * 1024 }
}
