package com.hqbot.android.phone

import com.hqbot.android.calls.CallOwner
import com.hqbot.android.calls.CallPhoneTransport
import com.hqbot.android.calls.PhoneCall
import com.hqbot.android.calls.PhonePlan
import com.hqbot.android.calls.PhoneReview
import com.hqbot.android.calls.validGuidance
import java.math.BigDecimal
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

internal data class PhoneConfirmation(
    val token: String,
    val title: String,
    val details: List<String>,
    val button: String,
    val expires: Long,
    val enabled: Boolean,
    val recording: Boolean,
    val providerRates: Boolean = false
) {
    override fun toString() = "PhoneConfirmation"
}

internal data class PhoneView(
    val loaded: Boolean,
    val connected: Boolean,
    val writable: Boolean,
    val setup: SavedPhone?,
    val inventory: PhoneInventory?,
    val history: List<PhoneHistoryItem>,
    val activeElsewhere: Boolean,
    val interrupted: Boolean,
    val needsSave: Boolean,
    private val accountWritable: Boolean = writable,
) {
    val active get() = history.firstOrNull { it.call.active }
    // A picker temporarily owns the focused window. Keep the local form mounted
    // until the account loses permission, without allowing provider actions.
    val canEditSetup get() = accountWritable && active == null && !activeElsewhere && !needsSave
    val canConfigure get() = writable && canEditSetup
    val ready get() = connected && setup != null && !interrupted && !needsSave
    override fun toString() = "PhoneView"
}

private class Ticket(
    val access: PhoneAccess,
    val account: PhoneAccount,
    val review: PhoneConfirmation,
    val approval: PhoneApproval,
    val charge: PhoneCharge?,
    val setup: PhoneSetupPlan?,
    val dial: DialIntent?,
    val bridge: Boolean
)

private const val ACTIVE = "Finish the current phone call and check its status first."
private const val READ_ONLY = "This conversation is read-only. Check the current Bot and any open request."
private const val BUSY = "Wait for the current phone request to finish."
private const val MISSING_PRICE = "A confirmed total cost is unavailable. This action is paused."
private const val SETUP_FIRST = "Check and save a phone setup first."

/**
 * Keep one instance per HQ account in the host model. Pass it as CallChatAccess.phone.
 * Call restore() for local state, collect changes in chat, and run monitor() while the
 * account is foregrounded. close() drops memory, signOut() additionally erases the vault.
 * No constructor, restore, monitor, or lifecycle callback sends a write to the provider.
 */
internal class PhoneServiceModel(
    val accountId: String,
    val demo: Boolean,
    private val vault: PhoneVault?,
    private val access: () -> PhoneAccess?,
    private val approve: suspend (PhoneApproval) -> Boolean = { false },
    private val quote: suspend (PhoneCharge) -> PhoneCost? = { null },
    private val now: () -> Long = System::currentTimeMillis,
    private val fixture: PhoneWire? = null,
    // The direct samplehost account has usage-based rates. A fixed-price integration must
    // never fall back to these terms when a quote is unavailable.
    private val providerRates: Boolean = false,
    private val accessFlow: StateFlow<PhoneAccess?>? = null
) : CallPhoneTransport, AutoCloseable {
    private val demoWire = if (demo) PhoneDemo() else null
    private val storage = Mutex()
    private val actions = Mutex()
    private val watching = Mutex()
    private val polls = ConcurrentHashMap.newKeySet<String>()
    private val ticket = AtomicReference<Ticket?>(null)
    private val _changes = MutableStateFlow(0L)
    val changes: StateFlow<Long> = _changes.asStateFlow()
    private val _accessSignal = MutableStateFlow(0L)
    @Volatile private var waitingForForeground = false
    @Volatile private var closed = false
    @Volatile private var book: PhoneBook? = null
    @Volatile private var inventory: PhoneInventory? = null
    @Volatile private var dirty = false

    init { require(accountId.isNotBlank() && (demo || vault != null)) }

    private fun api(account: PhoneAccount): PhoneApi = PhoneApi(
        if (demo) checkNotNull(demoWire) else fixture ?: samplehostWire(checkNotNull(account.key))
    )

    @Synchronized private fun publish(next: PhoneBook, unsaved: Boolean = false) {
        phoneRequire(!closed, ORIGINAL_CHAT)
        book = next
        dirty = unsaved
        _changes.value++
        _accessSignal.value++
    }

    private fun current() = book ?: throw PhoneProblem(STORAGE_ERROR)
    private fun currentAccount() = current().account ?: throw PhoneProblem("Connect samplehost in Phone calls first.")
    private fun currentAccess(owner: CallOwner, write: Boolean = false, chat: Boolean = false): PhoneAccess {
        val live = access() ?: throw PhoneProblem(ORIGINAL_CHAT)
        phoneRequire(!closed && live.owner == owner && owner.account == accountId && owner.demo == demo &&
            owner.profile.isNotBlank() && live.profileKey.isNotBlank() && live.foreground &&
            (!chat || owner.valid), ORIGINAL_CHAT)
        if (write) {
            phoneRequire(live.writable, READ_ONLY)
            phoneRequire(!dirty, SAVE_ERROR)
        }
        return live
    }

    private fun guard(stamp: PhoneAccess, write: Boolean = true) {
        phoneRequire(currentAccess(stamp.owner, write) == stamp, EXPIRED)
    }

    private fun PhoneRecord.belongsTo(stamp: PhoneAccess) = owner.account == accountId && owner.demo == demo &&
        owner.profile == stamp.owner.profile && profileKey == phoneHash(stamp.profileKey)

    private fun find(stamp: PhoneAccess, id: String, exact: Boolean = true): PhoneRecord =
        current().records.singleOrNull { it.id == id && it.belongsTo(stamp) && (!exact || it.owner == stamp.owner) }
            ?: throw PhoneProblem(ORIGINAL_CHAT)

    private suspend fun <T> exclusive(work: suspend () -> T): T {
        phoneRequire(actions.tryLock(), BUSY)
        return try { work() } finally { actions.unlock() }
    }

    suspend fun restore() = storage.withLock {
        phoneRequire(!closed, ORIGINAL_CHAT)
        if (book != null) return@withLock
        val next = if (demo) checkNotNull(demoWire).initialBook() else try {
            withContext(Dispatchers.IO) { PhoneStorage.decode(accountId, checkNotNull(vault).read(accountId)) }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            throw PhoneProblem(STORAGE_ERROR)
        }
        publish(next)
    }

    // Called with storage held. Once the provider has accepted a command, retain the receipt in
    // memory even on disk failure so a user can still stop the line. No automatic retry of writes.
    private suspend fun save(next: PhoneBook, receipt: Boolean = false) = withContext(NonCancellable) {
        phoneRequire(!closed, ORIGINAL_CHAT)
        if (!demo) {
            try {
                withContext(Dispatchers.IO) {
                    checkNotNull(vault).write(accountId, PhoneStorage.encode(accountId, next))
                }
            } catch (_: Exception) {
                if (receipt) publish(next, unsaved = true)
                throw PhoneProblem(SAVE_ERROR)
            }
        }
        publish(next)
    }

    suspend fun saveAgain(owner: CallOwner) = storage.withLock {
        currentAccess(owner)
        if (dirty) save(current())
    }

    @Synchronized override fun close() {
        closed = true
        ticket.set(null)
        book = null
        inventory = null
        _changes.value++
        _accessSignal.value++
    }

    fun notifyAccessChanged() {
        _accessSignal.value++
    }

    suspend fun signOut() {
        close()
        if (!demo) withContext(NonCancellable + Dispatchers.IO) {
            storage.withLock { checkNotNull(vault).write(accountId, null) }
        }
    }

    /** No provider I/O. A history list is profile scoped. A chat card must additionally match the full owner. */
    fun view(owner: CallOwner): PhoneView? {
        val stamp = access() ?: return null
        if (waitingForForeground && stamp.foreground && stamp.owner.account == accountId && stamp.owner.demo == demo) {
            notifyAccessChanged()
        }
        if (closed || owner != stamp.owner || owner.account != accountId || owner.demo != demo ||
            stamp.profileKey.isBlank() || owner.profile.isBlank()) return null
        val data = book
        val rows = data?.records.orEmpty().filter { it.belongsTo(stamp) }
        return PhoneView(data != null, data?.account != null, stamp.writable && stamp.foreground,
            data?.account?.setup, inventory, rows.map { it.present() }, data?.active?.belongsTo(stamp) == false,
            data?.setupInterrupted == true, dirty, accountWritable = stamp.writable)
    }

    override suspend fun history(owner: CallOwner): List<PhoneCall> {
        val stamp = currentAccess(owner, chat = true)
        restore()
        guard(stamp, write = false)
        return current().records.filter { it.owner == owner && it.belongsTo(stamp) }.map { it.present().call }
    }

    private suspend fun obtainApproval(approval: PhoneApproval, stamp: PhoneAccess) {
        guard(stamp)
        if (!demo) phoneRequire(approve(approval), "Device approval was canceled.")
        currentCoroutineContext().ensureActive()
        guard(stamp)
    }

    suspend fun connect(owner: CallOwner, input: String, replace: Boolean = false) = exclusive {
        val stamp = currentAccess(owner, write = true)
        restore()
        val prior = current().account
        phoneRequire(!demo && (prior != null) == replace)
        phoneRequire(current().active == null, ACTIVE)
        val key = PhoneKey.from(input)
        val approval = PhoneApproval(if (replace) PhoneAction.ReplaceKey else PhoneAction.Connect, owner,
            if (replace) "Replace samplehost key" else "Connect samplehost",
            listOf("Verify the key directly with api.samplehost.invalid. Store it encrypted on this device for this account.",
                "This only reads provider resources. No call or purchase.",
                if (replace) "Keep local history and choose the phone setup again." else "No phone setup changes yet."))
        ticket.set(null)
        obtainApproval(approval, stamp)
        val account = PhoneAccount(key, phoneId())
        val provider = api(account)
        val checked = provider.inspect(null, provider.directory())
        storage.withLock {
            guard(stamp)
            phoneRequire(current().account === prior && current().active == null)
            save(current().copy(account = account, setupInterrupted = false))
            inventory = checked
            _changes.value++
        }
    }

    suspend fun disconnect(owner: CallOwner) = exclusive {
        val stamp = currentAccess(owner, write = true)
        val account = currentAccount()
        phoneRequire(!demo && current().active == null, ACTIVE)
        ticket.set(null)
        obtainApproval(PhoneApproval(PhoneAction.Disconnect, owner, "Disconnect samplehost",
            listOf("Remove the key and setup for all Bots on this account from this device.",
                "Local history stays. samplehost numbers, routing and subscriptions won’t change.")), stamp)
        storage.withLock {
            guard(stamp)
            phoneRequire(current().account === account && current().active == null)
            save(current().copy(account = null, setupInterrupted = false))
            inventory = null
            _changes.value++
        }
    }

    suspend fun checkSetup(owner: CallOwner): PhoneInventory = exclusive {
        val stamp = currentAccess(owner)
        restore()
        val account = currentAccount()
        val provider = api(account)
        val checked = provider.inspect(account.setup, provider.directory())
        guard(stamp, write = false)
        phoneRequire(current().account === account)
        inventory = checked
        _changes.value++
        checked
    }

    private suspend fun prepare(
        stamp: PhoneAccess, account: PhoneAccount, setup: PhoneSetupPlan? = null,
        dial: DialIntent? = null, bridge: Boolean = false
    ): PhoneConfirmation {
        guard(stamp)
        phoneRequire(current().account === account && current().active == null)
        val owner = stamp.owner
        val request = dial?.charge() ?: setup?.takeIf { it.changes.isNotEmpty() }?.charge(owner)
        val charge = request?.copy(revision = phoneRevision(request.revision, owner.account, owner.profile,
            owner.session, stamp.profileKey, stamp.generation, account.tag, request.action.name))
        val variable = !demo && providerRates && charge != null && !bridge
        val cost = when {
            charge == null || variable -> null
            demo -> PhoneCost(charge.revision, BigDecimal("0.00"), "USD", now() + 180_000)
            else -> phoneReadOrNull { quote(charge) }
        }
        cost?.check(checkNotNull(charge), now())
        guard(stamp)
        phoneRequire(current().account === account && current().active == null)
        val expires = minOf(now() + (if (dial == null) 180_000L else 120_000L), cost?.validUntil ?: Long.MAX_VALUE)
        val details = buildList {
            add("Bot · ${owner.profile}")
            if (dial != null) add("Chat · ${owner.session}")
            addAll(dial?.details ?: checkNotNull(setup).details)
            add(when {
                demo -> "Offline demo · No charge. No one will be contacted."
                charge == null -> "Local settings only · No charge."
                variable && dial != null -> "samplehost bills your account at its current rates. Check the destination, assistant, detection and recording rates before placing this call. The final total depends on usage."
                variable -> "samplehost may charge your account for these changes. Check your account rates before applying them. There is no fixed quote."
                cost == null -> MISSING_PRICE
                else -> "Confirmed total · ${cost.label}"
            })
        }
        val title = if (dial != null) "Review call" else "Review phone setup"
        val action = if (dial != null) PhoneAction.Dial else PhoneAction.ApplySetup
        val review = PhoneConfirmation(phoneId(), title, details,
            if (dial == null) "Apply phone setup" else if (demo) "Start demo phone call" else "Place call",
            expires, variable || charge == null || cost != null, dial?.setup?.recording == true, variable)
        ticket.set(Ticket(stamp, account, review, PhoneApproval(action, owner, title, details, cost),
            charge, setup, dial, bridge))
        return review
    }

    suspend fun prepareSetup(owner: CallOwner, choices: PhoneChoices): PhoneConfirmation = exclusive {
        ticket.set(null)
        val stamp = currentAccess(owner, write = true)
        val account = currentAccount()
        phoneRequire(current().active == null, ACTIVE)
        account.rejectKeyIn(choices.callingFor, (choices.voice as? VoiceTarget.Configure)?.events?.url,
            (choices.questions as? QuestionTarget.Set)?.hook?.url)
        val plan = api(account).prepareSetup(account.setup, choices)
        prepare(stamp, account, setup = plan)
    }

    private fun checkReview(t: Ticket) {
        guard(t.access)
        phoneRequire(current().account === t.account && current().active == null, EXPIRED)
        phoneRequire(t.review.enabled, MISSING_PRICE)
        phoneRequire(now() < t.review.expires, EXPIRED)
        if (!t.review.providerRates) t.charge?.let { checkNotNull(t.approval.cost).check(it, now()) }
    }

    private suspend fun consume(owner: CallOwner, token: String, action: PhoneAction, bridge: Boolean = false,
        recordingConsent: Boolean = false, acceptRates: Boolean = false): Ticket {
        val t = ticket.getAndSet(null) ?: throw PhoneProblem(EXPIRED)
        phoneRequire(t.review.token == token && t.access.owner == owner && action == t.approval.action &&
            t.bridge == bridge, EXPIRED)
        phoneRequire(!t.review.providerRates || (providerRates && !bridge && acceptRates),
            "Check the current samplehost rates and confirm the charges for this request first.")
        phoneRequire(!t.review.recording || (!bridge && recordingConsent), "Confirm permission to record first.")
        checkReview(t)
        obtainApproval(t.approval, t.access)
        checkReview(t)
        if (!demo && t.charge != null && !t.review.providerRates) {
            val approved = checkNotNull(t.approval.cost)
            val fresh = phoneReadOrNull { quote(t.charge) } ?: throw PhoneProblem(MISSING_PRICE)
            fresh.check(t.charge, now())
            phoneRequire(fresh.currency == approved.currency && fresh.amount.compareTo(approved.amount) == 0 &&
                fresh.validUntil >= t.review.expires, "The confirmed price changed. Review the current cost first.")
            checkReview(t)
        }
        return t
    }

    override suspend fun cancel(owner: CallOwner, token: String) = discard(owner, token)

    fun discard(owner: CallOwner, token: String) {
        val prior = ticket.get() ?: return
        if (prior.access.owner == owner && prior.review.token == token) ticket.compareAndSet(prior, null)
    }

    suspend fun applySetup(owner: CallOwner, token: String, acceptRates: Boolean = false) = exclusive {
        val t = consume(owner, token, PhoneAction.ApplySetup, acceptRates = acceptRates)
        val plan = checkNotNull(t.setup)
        val provider = api(t.account)
        val latest = provider.prepareSetup(t.account.setup, plan.choices)
        phoneRequire(latest.revision == plan.revision)
        checkReview(t)
        if (latest.changes.isNotEmpty()) {
            storage.withLock {
                checkReview(t)
                save(current().copy(setupInterrupted = true))
                inventory = null
                _changes.value++
            }
        }
        val applied = latest.apply(provider) { checkReview(t) }
        storage.withLock {
            checkReview(t)
            save(current().copy(account = t.account.configured(applied), setupInterrupted = false))
            inventory = null
            _changes.value++
        }
    }

    suspend fun prepareCall(owner: CallOwner, proposal: PhoneProposal): PhoneConfirmation =
        prepareCall(owner, proposal, bridge = false)

    private suspend fun prepareCall(owner: CallOwner, proposal: PhoneProposal, bridge: Boolean): PhoneConfirmation = exclusive {
        ticket.set(null)
        val stamp = currentAccess(owner, write = true, chat = true)
        restore()
        val account = currentAccount()
        val saved = account.setup ?: throw PhoneProblem(SETUP_FIRST)
        phoneRequire(!current().setupInterrupted, SETUP_FIRST)
        phoneRequire(current().active == null, ACTIVE)
        phoneRequire(!bridge || !saved.recording, "Use Phone calls to review recording permission.")
        account.rejectKeyIn(proposal.plan.name, proposal.plan.purpose, proposal.greeting, proposal.plan.to)
        val valid = proposal.validated(saved.from, demo)
        phoneRequire(!bridge || valid == proposal, "Review the normalized destination first.")
        val provider = api(account)
        val dial = DialIntent(owner, provider.verify(saved), valid)
        prepare(stamp, account, dial = dial, bridge = bridge)
    }

    override suspend fun review(owner: CallOwner, plan: PhonePlan): PhoneReview {
        val review = prepareCall(owner, PhoneProposal(plan), bridge = true)
        if (!review.enabled) {
            discard(owner, review.token)
            throw PhoneProblem(MISSING_PRICE)
        }
        return PhoneReview(review.token, review.expires, plan, review.details)
    }

    override suspend fun dial(owner: CallOwner, token: String): PhoneCall =
        place(owner, token, bridge = true, recordingConsent = false)

    suspend fun placeCall(owner: CallOwner, token: String, recordingConsent: Boolean = false, acceptRates: Boolean = false): PhoneCall =
        place(owner, token, bridge = false, recordingConsent = recordingConsent, acceptRates = acceptRates)

    private suspend fun place(owner: CallOwner, token: String, bridge: Boolean, recordingConsent: Boolean,
        acceptRates: Boolean = false): PhoneCall =
        exclusive {
            val t = consume(owner, token, PhoneAction.Dial, bridge, recordingConsent, acceptRates)
            val intent = checkNotNull(t.dial)
            val provider = api(t.account)
            val latest = provider.verify(intent.setup)
            phoneRequire(latest.revision == intent.verified.revision && !current().setupInterrupted)
            checkReview(t)
            val planned = PhoneRecord(owner, phoneHash(t.access.profileKey), phoneId(), t.account.tag,
                intent.proposal, intent.setup.from, intent.setup.assistantName, intent.setup.recording,
                intent.setup.questionHook != null, intent.opening,
                if (t.review.providerRates) "samplehost usage rates" else checkNotNull(t.approval.cost).label, now())
            storage.withLock {
                checkReview(t)
                save(current().add(planned))
            }
            // The receipt must survive a screen dismissal. Never start a second POST, including
            // when the network drops after samplehost has accepted the first one.
            withContext(NonCancellable) {
                val placed = try {
                    guard(t.access)
                    phoneRequire(now() < t.review.expires && current().active === planned, EXPIRED)
                    val receipt = provider.dial(intent, planned.id)
                    planned.copy(phase = PhonePhase.Ringing, receipt = receipt)
                } catch (denied: PhoneRefused) {
                    planned.copy(phase = PhonePhase.Failed, ended = now(), detail = denied.notice)
                } catch (_: Exception) {
                    planned.uncertain()
                }
                storage.withLock {
                    phoneRequire(current().active === planned && current().account === t.account)
                    save(current().replace(placed), receipt = true)
                }
                // Retain an accepted receipt in the original account, even when navigation changed
                // while the POST was in flight. Never hand it to a replacement chat.
                guard(t.access, write = false)
                placed.present().call
            }
        }

    /** Only GETs. A slow poll cannot overwrite a newer request to stop, a reply or deletion. */
    private suspend fun refresh(stamp: PhoneAccess, start: PhoneRecord): PhoneRecord {
        val account = current().account
        if (account == null || account.tag != start.accountTag || start.receipt == null || dirty) return start
        if (!polls.add(start.id)) return start
        try {
            val next = api(account).observe(start, now)
            return storage.withLock {
                guard(stamp, write = false)
                val latest = find(stamp, start.id, exact = false)
                if (latest !== start || current().account !== account || dirty) return@withLock latest
                if (next != start) save(current().replace(next), receipt = true)
                next
            }
        } finally {
            polls.remove(start.id)
        }
    }

    override suspend fun checkCall(owner: CallOwner, id: String): PhoneCall {
        val stamp = currentAccess(owner, chat = true)
        restore()
        guard(stamp, write = false)
        val row = refresh(stamp, find(stamp, id))
        guard(stamp, write = false)
        return row.present().call
    }

    /**
     * Cooperative, foreground-only monitoring. Multiple surfaces can share the same model.
     * Cancellations end GETs, never place or end calls. The provider's reviewed limit is on the leg.
     */
    suspend fun monitor() = watching.withLock {
        restore()
        while (!closed && currentCoroutineContext().isActive) {
            val version = _changes.value
            val data = book ?: break
            val hasPollable = data.records.any {
                it.receipt != null && it.accountTag == data.account?.tag && (it.active || it.settling)
            }
            if (!hasPollable || dirty) {
                // Idle (or unsaved local write / unconfirmed dial without receipt): suspend with zero access() polling.
                _changes.first { it != version || closed }
                continue
            }
            val stamp = access()
            if (stamp == null || !stamp.foreground || stamp.owner.account != accountId || stamp.owner.demo != demo) {
                if (accessFlow != null) {
                    combine(accessFlow, _accessSignal) { next, _ -> next }.first { next ->
                        closed || book?.records?.none {
                            it.receipt != null && it.accountTag == book?.account?.tag && (it.active || it.settling)
                        } == true ||
                            (next != null && next.foreground && next.owner.account == accountId && next.owner.demo == demo)
                    }
                } else {
                    val signal = _accessSignal.value
                    waitingForForeground = true
                    try {
                        // Wake immediately on notifyAccessChanged() / publish() / close(), with a 30s safety cap
                        // when an active call exists without an external accessFlow so focus loss can never deadlock.
                        withTimeoutOrNull(30_000L) {
                            _accessSignal.first { it != signal || closed }
                        }
                    } finally {
                        waitingForForeground = false
                    }
                }
                continue
            }
            val target = data.records.firstOrNull {
                it.belongsTo(stamp) && it.receipt != null && it.accountTag == data.account?.tag &&
                    (it.active || it.settling)
            }
            if (target == null) {
                // Active call belongs to another Bot on this account; wake immediately on state change/close or bot switch.
                withTimeoutOrNull(2500L) { _changes.first { it != version || closed } }
                continue
            }
            val updated = phoneReadOrNull { refresh(stamp, target) }
            delay(if (updated == null || updated.unconfirmed || updated.settling) 6000L else 2500L)
        }
    }

    override suspend fun intervene(owner: CallOwner, id: String, text: String, questionId: String?): PhoneCall = exclusive {
        val stamp = currentAccess(owner, write = true, chat = true)
        phoneRequire(validGuidance(text) && cleanPhoneWords(text, 600), "Enter a short answer without private information.")
        val before = find(stamp, id)
        val account = currentAccount()
        account.rejectKeyIn(text)
        phoneRequire(before.canGuide && before.accountTag == account.tag &&
            before.asked?.visible?.id == questionId, "The question or call changed. Review it again.")
        val provider = api(account)
        val latest = provider.observe(before, now)
        val command = phoneId()
        val reservation = storage.withLock {
            guard(stamp)
            phoneRequire(find(stamp, id) === before && current().account === account, CHANGED)
            if (!latest.canGuide || latest.asked != before.asked || latest.asked?.visible?.id != questionId) {
                save(current().replace(latest), receipt = true)
                throw PhoneProblem("The question or call changed. Review it again.")
            }
            val reserved = latest.copy(pendingGuidance = command)
            save(current().replace(reserved))
            reserved
        }
        val message = text.trim()
        val question = reservation.asked
        withContext(NonCancellable) {
            guard(stamp)
            phoneRequire(current().active?.let { it.id == id && it.hangup == null &&
                it.pendingGuidance == command && it.asked == question } == true, CHANGED)
            provider.guide(checkNotNull(reservation.receipt).control, command,
                question?.answer(message) ?: guideMessages(message))
            storage.withLock {
                // Even when End was pressed during this write, retain the owner's acknowledged words.
                val row = current().records.singleOrNull { it.id == id && it.pendingGuidance == command }
                    ?: throw PhoneProblem(CHANGED)
                val sent = row.copy(
                    lines = (row.lines + CallLine("You", message, now())).recentLines(),
                    answered = if (question == null) row.answered else row.answered + question.key,
                    asked = if (row.asked?.key == question?.key) null else row.asked,
                    pendingGuidance = null,
                    detail = if (row.phase == PhonePhase.Talking) "" else row.detail
                )
                save(current().replace(sent), receipt = true)
                guard(stamp, write = false)
                sent.present().call
            }
        }
    }

    /** User checked the conversation after an uncertain delivery. This never resends a message. */
    suspend fun resolveGuidance(owner: CallOwner, id: String) = exclusive {
        val stamp = currentAccess(owner, write = true, chat = true)
        storage.withLock {
            guard(stamp)
            val row = find(stamp, id)
            phoneRequire(row.active && row.pendingGuidance != null)
            save(current().replace(row.copy(pendingGuidance = null, unconfirmed = true,
                detail = "Refresh the conversation before sending guidance.")))
        }
    }

    /** This remains available in a read-only chat and while a long read or reply is pending. */
    override suspend fun hangUp(owner: CallOwner, id: String): PhoneCall {
        val stamp = currentAccess(owner, chat = true)
        val account = currentAccount()
        val ending = storage.withLock {
            guard(stamp, write = false)
            val row = find(stamp, id)
            phoneRequire(row.active && row.receipt != null && row.accountTag == account.tag &&
                row.hangup == null, "No confirmed call is available to end. Check the latest status.")
            val next = row.copy(phase = PhonePhase.Ending, hangup = phoneId(), asked = null,
                detail = "Waiting for the phone service to confirm the end.")
            try {
                save(current().replace(next), receipt = true)
            } catch (error: PhoneProblem) {
                // A storage failure must not prevent stopping a chargeable call. A process restart
                // only reads status and never posts a second hangup on its own.
                if (current().active !== next || !dirty) throw error
            }
            next
        }
        return withContext(NonCancellable) {
            guard(stamp, write = false)
            val provider = api(account)
            val ended = try {
                provider.hangup(checkNotNull(ending.receipt).control, checkNotNull(ending.hangup))
                false
            } catch (failure: PhoneRefused) {
                if (!failure.ended) throw PhoneProblem("End unconfirmed. The call may still be billed. Check samplehost.")
                true
            }
            if (ended) storage.withLock {
                val latest = current().records.singleOrNull { it.id == id } ?: throw PhoneProblem(CHANGED)
                val done = latest.withOutcome(jsonOf("is_alive" to false), emptyList(), now())
                save(current().replace(done), receipt = true)
            }
            val result = current().records.singleOrNull { it.id == id } ?: throw PhoneProblem(CHANGED)
            val checked = if (demo && result.active) refresh(stamp, result) else result
            guard(stamp, write = false)
            checked.present().call
        }
    }

    suspend fun resolveDial(owner: CallOwner, id: String) = exclusive {
        val stamp = currentAccess(owner, write = true, chat = true)
        val row = find(stamp, id)
        phoneRequire(row.phase == PhonePhase.Uncertain && row.receipt == null)
        obtainApproval(PhoneApproval(PhoneAction.ResolveDial, owner, "Confirm this call is no longer active",
            listOf("From ${row.from} to ${row.proposal.plan.to}", "Reviewed cost · ${row.cost}",
                "This only clears the local hold. It won’t hang up or redial.")), stamp)
        storage.withLock {
            guard(stamp)
            phoneRequire(find(stamp, id) === row)
            save(current().replace(row.copy(phase = PhonePhase.Unknown, ended = now(), unconfirmed = false,
                detail = "You confirmed the call is no longer active. The outcome is unknown.")))
        }
    }

    /** Delete only ended rows belonging to this profile. Bind clear-all to the exact reviewed set. */
    suspend fun deleteHistory(owner: CallOwner, ids: Set<String>) = exclusive {
        val stamp = currentAccess(owner, write = true)
        val selected = ids.toSet()
        val rows = current().records.filter { it.id in selected && it.belongsTo(stamp) && !it.active }
        phoneRequire(selected.isNotEmpty() && rows.size == selected.size)
        val details = rows.map { "${it.proposal.plan.to} · ${it.phase.label} · ${it.owner.session}" } +
            "Only local call details and transcripts are removed. Chat, drafts and samplehost records stay in place."
        obtainApproval(PhoneApproval(PhoneAction.DeleteHistory, owner, "Remove ${rows.size} local call records", details), stamp)
        storage.withLock {
            guard(stamp)
            phoneRequire(rows.all { find(stamp, it.id, exact = false) === it })
            save(current().copy(records = current().records.filterNot { it.id in selected }))
        }
    }

    /**
     * Persist the claim first, then call the host only for an explicit Add to draft tap.
     * A crash, exception or uncertain handoff never invokes the callback on resume.
     */
    suspend fun addToDraft(owner: CallOwner, id: String, reviewedText: String, add: suspend (PhoneDraft) -> Boolean) = exclusive {
        val stamp = currentAccess(owner, write = true, chat = true)
        phoneRequire(!demo, "The demo keeps its result here.")
        val row = find(stamp, id)
        val result = row.present().call.result ?: throw PhoneProblem("Wait until the call ends.")
        phoneRequire(row.draft == DraftStatus.Pending &&
            (reviewedText == result.draftText(false) || reviewedText == result.draftText(true)),
            "The result changed. Review the latest version.")
        storage.withLock {
            guard(stamp)
            phoneRequire(find(stamp, id) === row)
            save(current().replace(row.copy(draft = DraftStatus.Unconfirmed)))
        }
        currentCoroutineContext().ensureActive()
        guard(stamp)
        val inserted = try {
            add(PhoneDraft(owner, id, reviewedText))
        } catch (_: Exception) {
            throw PhoneProblem("Draft insertion is unconfirmed. Check the original chat.")
        }
        withContext(NonCancellable) {
            storage.withLock {
                val latest = current().records.singleOrNull { it.id == id && it.owner == owner }
                    ?: throw PhoneProblem(ORIGINAL_CHAT)
                save(current().replace(latest.copy(draft = if (inserted) DraftStatus.Added else DraftStatus.Pending)),
                    receipt = true)
            }
        }
        phoneRequire(inserted, "The draft wasn’t changed. Open the original chat and review it again.")
    }

    /** A host can acknowledge an idempotent insertion after process loss. No content is delivered here. */
    suspend fun acknowledgeDraft(owner: CallOwner, id: String) = exclusive {
        val stamp = currentAccess(owner, write = true, chat = true)
        storage.withLock {
            guard(stamp)
            val row = find(stamp, id)
            phoneRequire(!row.active && row.draft == DraftStatus.Unconfirmed)
            save(current().replace(row.copy(draft = DraftStatus.Added)))
        }
    }
}
