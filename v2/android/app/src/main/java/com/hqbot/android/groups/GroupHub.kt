package com.hqbot.android.groups

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class GroupPane { Conversation, Info, Activity }

/** Page-scoped navigation and command handling. A refresh is always a read. The only
 * actions that can start a turn are reached via a review on the visible page. */
internal class GroupHub(
    val gateway: GroupGateway,
    private val scope: CoroutineScope,
    private val storage: GroupStorage,
    val selected: String,
    val demo: Boolean,
    val audio: RoomAudio? = null,
    private val onRoomsChanged: () -> Unit = {},
    val directDraft: (String) -> Unit,
) {
    private val repository = GroupRepository(gateway)
    private val hosted = repository.hosted
    private val journals = mutableMapOf<String, GroupJournal>()
    private val books = mutableStateMapOf<String, RoomBook>()
    private val unavailable = mutableStateMapOf<String, Boolean>()
    private val muted = mutableStateMapOf<String, Long>()
    private var driver: GroupDriver? = null
    private var loadingJob: Job? = null
    private var command: Job? = null
    private var saving: Job? = null
    private var closed = false
    private var stopping = false
    private var currentKey by mutableStateOf("")
    var directory by mutableStateOf<GroupIndex?>(null)
        private set
    var current by mutableStateOf<GroupView?>(null)
        private set
    var pane by mutableStateOf(GroupPane.Conversation)
    var busy by mutableStateOf(false)
        private set
    var reading by mutableStateOf(false)
        private set
    var stale by mutableStateOf(false)
        private set
    var interruptible by mutableStateOf(false)
        private set
    var issue by mutableStateOf("")
    var notice by mutableStateOf("")
    var field by mutableStateOf(TextFieldValue())
        private set
    var reply by mutableStateOf(Draft())
        private set
    var search by mutableStateOf("")
    var find by mutableStateOf("")
    var finding by mutableStateOf(false)
    var threadFilter by mutableStateOf("")
    var panel by mutableStateOf<(@Composable () -> Unit)?>(null)
        private set
    var foreground by mutableStateOf(false)
    val draft get() = reply.copy(text = field.text)
    val room get() = current?.room
    val hasRoom get() = currentKey.isNotEmpty()
    val usable get() = !busy && foreground && !stale && !closed
    val book get() = room?.let { bookFor(it) } ?: RoomBook()
    val stored get() = room?.let { unavailable[bookKey(it)] != true && books.containsKey(bookKey(it)) } == true
    val writable get() = usable && stored && current?.writable == true
    val canCreate get() = usable && directory?.let { d ->
        d.features.known && !d.features.readOnly && d.bots.count { !it.hidden && !it.readOnly } >= 2 &&
            (d.features.driver && d.features.allows("groups.create") || d.mirrorWritable)
    } == true

    private fun bookKey(room: GroupRoom) = room.ownerBinding + "/" + room.key
    fun bookFor(room: GroupRoom) = books[bookKey(room)] ?: RoomBook()
    fun protectedProfiles(): Set<String>? {
        val entries = directory ?: return null
        if (entries.warning.isNotEmpty() || stale) return null
        return buildSet {
            for (item in entries.rooms) {
                val saved = bookFor(item)
                val active = current?.takeIf { it.room.key == item.key }
                if (unavailable[bookKey(item)] == true || saved.outbox != null || saved.waiting != null ||
                    saved.holds.isNotEmpty() || saved.plan != null ||
                    (if (active == null) saved.draft.present else draft.present || !active.idle || active.holds.isNotEmpty())) {
                    add(item.owner)
                    item.members.filterNot { it.remote }.forEach { add(it.profile) }
                }
            }
        }
    }
    fun mutedUntil(room: GroupRoom) = muted[room.muteKey()] ?: 0L
    fun nextMuteExpiry() = muted.values.filter { it in 1 until MUTE_ALWAYS }.minOrNull()
    fun expireMutes(now: Long) {
        for ((key, until) in muted.toMap()) {
            if (until in 1 until MUTE_ALWAYS && until <= now) muted[key] = 0L
        }
    }

    fun mute(room: GroupRoom, until: Long) {
        if (closed || busy || !foreground || room.key != currentKey || !stored) return
        busy = true
        scope.launch {
            try {
                val key = room.muteKey()
                storage.write(key, RoomBook(mutedUntil = until))
                muted[key] = until
                panel = null
                // The device setting can finish while the hosted history is still loading.
                if (!closed && foreground && current?.room?.muteKey() == key) {
                    notice = if (until == 0L) "Group replies unmuted." else "Group replies muted on this device."
                }
            } catch (e: Exception) {
                issue = e.groupWords(STORAGE_ERROR)
            } finally {
                busy = false
            }
        }
    }

    private fun journalFor(r: GroupRoom): GroupJournal {
        val key = digest(r.ownerBinding, r.key)
        return journals.getOrPut(key) {
            GroupJournal(storage, key) changed@{ updated ->
                if (closed) return@changed
                val old = books[bookKey(r)]
                books[bookKey(r)] = updated
                val removed = old?.draft?.memo?.file
                if (removed != null && updated.draft.memo?.file != removed && updated.outbox == null) {
                    scope.launch(NonCancellable + Dispatchers.Main.immediate) {
                        try { audio?.erase(removed) } catch (_: Exception) { /* Removed with this account. */ }
                    }
                }
                if (r.key == currentKey && room?.ownerBinding == r.ownerBinding &&
                    old?.outbox != null && updated.outbox == null &&
                    !updated.draft.present && draft == old.draft) restore(Draft())
            }
        }
    }

    private fun restore(value: Draft) {
        field = TextFieldValue(value.text, TextRange(value.text.length))
        reply = value.copy(text = "")
    }
    private fun saveDraft(now: Boolean = false) {
        val r = room ?: return
        if (!stored) return
        val capture = draft
        val journal = journalFor(r)
        saving?.cancel()
        if (capture == journal.value.draft && !now) return
        // Once a page leaves, the only outstanding work allowed is a device-local draft flush.
        val owner = if (now) CoroutineScope(NonCancellable + Dispatchers.Main.immediate) else scope
        saving = owner.launch(start = CoroutineStart.UNDISPATCHED) {
            if (!now) delay(220)
            try {
                withContext(NonCancellable) {
                    journal.update {
                        // A draft flush queued before a receipt or an upload can only edit that same clip.
                        if (it.draft.memo?.file == capture.memo?.file && it.draft.memo?.phase == capture.memo?.phase)
                            it.copy(draft = capture) else it
                    }
                }
            } catch (e: Exception) {
                if (!closed && currentKey == r.key) issue = e.groupWords(STORAGE_ERROR)
            }
        }
    }
    val canEditDraft get() = stored && (!busy || interruptible && book.waiting != null)

    fun edit(value: TextFieldValue) {
        if (value.text.length > 64_000 || !canEditDraft) return
        field = value
        saveDraft()
    }
    fun replyTo(entry: GroupEntry?) {
        if (busy) return
        reply = reply.copy(reply = entry?.key.orEmpty(), thread = entry?.threadKey.orEmpty())
        saveDraft()
    }
    fun insert(text: String) {
        val next = field.text + (if (field.text.isNotEmpty()) "\n\n" else "") + text
        edit(TextFieldValue(next, TextRange(next.length)))
    }

    private suspend fun openBook(r: GroupRoom): GroupJournal? {
        val journal = journalFor(r)
        return try {
            books[bookKey(r)] = journal.open()
            val muteKey = r.muteKey()
            if (muted[muteKey] == null) muted[muteKey] = storage.read(muteKey)?.mutedUntil ?: 0L
            unavailable.remove(bookKey(r))
            journal
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            unavailable[bookKey(r)] = true
            null
        }
    }

    private suspend fun list() {
        val data = repository.index()
        gateway.guard()
        for (r in data.rooms) {
            gateway.guard()
            if (openBook(r) == null) issue = STORAGE_ERROR
        }
        gateway.guard()
        directory = data
    }
    private fun show(view: GroupView) {
        if (closed || view.room.key != currentKey) return
        current = view
        directory = directory?.let { old ->
            old.copy(rooms = old.rooms.map { if (it.key == view.room.key) view.room else it })
        }
    }

    private suspend fun readRoom(r: GroupRoom, earlier: Boolean = false, full: Boolean = false) {
        val journal = openBook(r)
        gateway.guard()
        val view = when {
            r.hosted -> hosted.load(r, earlier, full)
            journal != null -> {
                val runner = driver ?: GroupDriver(repository, journal, ::show).also { driver = it }
                runner.load(r)
            }
            else -> repository.fresh(r).let {
                GroupView(it.room.copy(readOnly = true), GroupFeatures(readOnly = true), it.entries)
            }
        }
        gateway.guard()
        if (currentKey != r.key) return
        show(view)
        if (journal == null) {
            issue = STORAGE_ERROR
            return
        }
        val at = if (r.hosted) view.room.latest else view.room.updated
        if (journal.value.lastRead != at || journal.value.unread) {
            journal.update { it.copy(lastRead = at, unread = false) }
        }
        val pending = journal.value.outbox
        if (pending != null && r.hosted && pending.identity == view.room.identity && pending.found(view.entries)) {
            journal.accepted(pending)
            notice = "Delivery confirmed."
        }
    }

    fun refresh(earlier: Boolean = false, silent: Boolean = false) {
        if (closed || !foreground || reading || busy || panel != null && !stale) return
        val before = room
        if (!silent) { issue = ""; notice = "" }
        reading = true
        loadingJob = scope.launch {
            try {
                if (before == null) list() else readRoom(before, earlier, !silent)
                stale = false
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                stale = true
                issue = e.groupWords()
            } finally {
                reading = false
            }
        }
    }

    fun select(r: GroupRoom) {
        if (busy || closed || panel != null) return
        if (hasRoom && currentKey != r.key) saveDraft(now = true)
        loadingJob?.cancel()
        currentKey = r.key
        pane = GroupPane.Conversation
        driver = null
        issue = ""
        notice = ""
        find = ""
        finding = false
        threadFilter = ""
        restore(bookFor(r).draft)
        val prior = loadingJob
        reading = true
        stale = true
        current = GroupView(r, GroupFeatures(readOnly = true), if (r.hosted) emptyList() else bookFor(r).history)
        loadingJob = scope.launch {
            try {
                prior?.join()
                reading = true
                val local = openBook(r)
                if (local != null && !draft.present) restore(local.value.draft)
                readRoom(r, full = true)
                stale = false
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                issue = e.groupWords()
            } finally {
                reading = false
            }
        }
    }

    fun open(content: @Composable () -> Unit) {
        if (busy || closed) return
        issue = ""
        notice = ""
        panel = content
    }
    fun dismiss() {
        if (!busy) {
            panel = null
            issue = ""
            if (stale && foreground) refresh()
        }
    }
    fun back() {
        if (busy || panel != null) return
        if (pane != GroupPane.Conversation) {
            pane = if (pane == GroupPane.Activity) GroupPane.Info else GroupPane.Conversation
            return
        }
        if (finding) { find = ""; finding = false; return }
        if (threadFilter.isNotEmpty()) { threadFilter = ""; return }
        if (hasRoom) {
            saveDraft(now = true)
            loadingJob?.cancel()
            reading = false
            currentKey = ""
            current = null
            driver = null
            restore(Draft())
            stale = false
            refresh()
        }
    }

    fun pause() {
        foreground = false
        loadingJob?.cancel()
        reading = false
        command?.cancel()
        if (busy) panel = null
        interruptible = false
        stale = true
        saveDraft(now = true)
    }
    fun dispose() {
        pause()
        closed = true
        gateway.close()
    }

    fun organize(r: GroupRoom, update: (RoomBook) -> RoomBook) {
        if (busy || closed) return
        scope.launch {
            try {
                val journal = openBook(r) ?: refuse(STORAGE_ERROR)
                journal.update(update)
            } catch (e: Exception) {
                issue = e.groupWords(STORAGE_ERROR)
            }
        }
    }

    private fun action(
        allowStop: Boolean = false, after: suspend () -> Unit = {}, work: suspend () -> Unit,
    ) {
        if (!usable) return
        val read = loadingJob
        read?.cancel()
        busy = true
        issue = ""
        notice = ""
        interruptible = allowStop
        command = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var completed = false
            try {
                read?.join()
                gateway.guard()
                work()
                completed = true
                gateway.guard()
                panel = null
                interruptible = false
                after()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (e: Exception) {
                issue = if (completed) "The action finished, but the group couldn’t reload. Refresh before trying again."
                    else e.groupWords(if (book.outbox != null || book.waiting != null)
                        "Delivery is unconfirmed. Check it here before trying again." else UNCONFIRMED)
                if (panel == null || book.outbox != null || book.waiting != null) {
                    panel = null
                    stale = true
                }
            } finally {
                if (!stopping) { busy = false; interruptible = false }
            }
        }
    }

    fun create(opened: GroupIndex, name: String, picked: List<String>, picture: String? = null) {
        var made: GroupRoom? = null
        action(after = {
            val result = made ?: refuse(UNCONFIRMED)
            val photoSaved = if (picture != null && result.hosted) {
                try { saveLocalPhoto(result, picture); true }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) { false }
            } else true
            directory = opened.copy(rooms = listOf(result) + opened.rooms.filterNot { it.key == result.key })
            onRoomsChanged()
            search = ""
            busy = false
            select(result)
            if (!photoSaved) issue = "Group created. Couldn’t save the photo on this device."
        }) {
            val intent = digest(name, array(picked), opened.features.hosts(picked), opened.primary)
            val pointer = GroupJournal(storage, digest("new-group", opened.install, opened.primary, intent))
            val last = pointer.open()
            val id = last.createId.ifEmpty { uid() }
            made = repository.create(opened, name, picked, id, picture) {
                pointer.update { it.copy(createId = id, createIntent = intent) }
            }
            pointer.update { RoomBook() }
        }
    }

    fun recordingAllowed(view: GroupView, clip: RoomMemo?) =
        writable && pane == GroupPane.Conversation && audio?.current() == true && !view.room.hosted &&
            view.room.members.none { it.remote } && view.room.identity == room?.identity &&
            book.outbox == null && book.waiting == null && draft.memo == clip

    /** Keep audio and typed text in a single durable draft before exposing a Send action. */
    private suspend fun changeMemo(view: GroupView, old: RoomMemo?, next: RoomMemo?) {
        val journal = journalFor(view.room)
        saving?.cancelAndJoin()
        gateway.guard()
        requireGroup(foreground && stored && currentKey == view.room.key && draft.memo == old &&
            room?.identity == view.room.identity && !closed && audio?.current() == true, CHANGED)
        val revised = draft.copy(memo = next)
        withContext(NonCancellable + Dispatchers.Main.immediate) {
            journal.update {
                requireGroup(it.outbox == null && it.draft.memo?.file == old?.file, CHANGED)
                it.copy(draft = revised)
            }
            if (!closed && currentKey == view.room.key) reply = reply.copy(memo = next)
        }
    }

    suspend fun record(view: GroupView, data: ByteArray, mime: String): Boolean {
        val source = audio ?: return false
        if (!recordingAllowed(view, null)) return false
        busy = true
        try {
            gateway.guard()
            val clip = source.save(view.room, data, mime)
            try {
                changeMemo(view, null, clip)
                return true
            } finally {
                if (journalFor(view.room).value.draft.memo?.file != clip.file) source.erase(clip.file)
            }
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            issue = error.groupWords("Couldn’t save the recording. Check the group and try again.")
            return false
        } finally { busy = false }
    }

    fun caption(view: GroupView, old: RoomMemo, words: String): Boolean {
        if (!recordingAllowed(view, old) || old.roomIdentity != view.room.identity || old.phase == MemoPhase.Uploading)
            return false
        reply = reply.copy(memo = old.copy(words = words))
        saveDraft(now = true)
        return true
    }

    fun discardMemo(view: GroupView, old: RoomMemo) = action {
        changeMemo(view, old, null)
    }

    fun checkMemo(view: GroupView, clip: RoomMemo) = action {
        val source = audio ?: refuse(SCOPE_CHANGED)
        requireGroup(draft.memo == clip && clip.roomIdentity == view.room.identity, CHANGED)
        val confirmed = try { source.verify(clip) }
        catch (failure: Exception) { refuse(failure.groupWords(CHECK_MEMO)) }
        changeMemo(view, clip, confirmed)
        notice = "Recording verified. Review the message before sending."
    }

    fun reviewMessage(view: GroupView, seen: Draft) {
        if (!writable || book.outbox != null || draft != seen || room?.revisionKey != view.room.revisionKey) return
        val local = seen.memo
        fun present() {
            val delivery = try { prepareDelivery(view, draft) }
            catch (problem: GroupProblem) { issue = problem.words; return }
            panel = { SendReview(this, view, delivery, retry = false) }
        }
        if (local?.phase != MemoPhase.Local) return present()
        // Preparation reads only the primary profile's file root. No bytes leave before Send.
        action(after = { present() }) {
            val destination = audio?.reserve(local) ?: refuse(SCOPE_CHANGED)
            requireGroup(draft == seen, CHANGED)
            changeMemo(view, local, destination)
        }
    }

    private suspend fun uploadReviewedMemo(view: GroupView, clip: RoomMemo) {
        val source = audio ?: refuse(SCOPE_CHANGED)
        requireGroup(clip.roomIdentity == view.room.identity && clip.phase == MemoPhase.Reserved, CHANGED)
        val sending = clip.copy(phase = MemoPhase.Uploading)
        changeMemo(view, clip, sending)
        gateway.guard()
        try { source.upload(sending) }
        catch (e: Exception) { refuse(e.groupWords(CHECK_MEMO)) }
        changeMemo(view, sending, clip.copy(phase = MemoPhase.Ready))
    }

    fun send(view: GroupView, delivery: Delivery) = action(allowStop = !view.room.hosted,
        after = { readRoom(view.room, full = true) }) {
        val journal = journalFor(view.room)
        saving?.cancelAndJoin()
        val original = draft
        journal.update { it.copy(draft = original) }
        requireGroup(delivery.key == currentKey && (journal.value.outbox == delivery ||
            prepareDelivery(view, original, delivery.id) == delivery), CHANGED)
        panel = null
        if (delivery.reply.isEmpty() || delivery.thread != threadFilter) threadFilter = ""
        if (view.room.hosted) {
            gateway.changing {
                hosted.send(view, delivery) { journal.markPending(delivery) }
                journal.accepted(delivery)
            }
        } else {
            val recording = original.memo?.takeIf { journal.value.outbox == null }
            if (recording != null) requireGroup(recording.phase == MemoPhase.Reserved ||
                recording.phase == MemoPhase.Ready, CHECK_MEMO)
            val upload: (suspend () -> Unit)? = if (recording != null && recording.phase == MemoPhase.Reserved)
                ({ uploadReviewedMemo(view, recording) }) else null
            (driver ?: refuse(CHANGED)).send(view, delivery, upload)
        }
    }

    fun checkDelivery(view: GroupView, delivery: Delivery) = action(after = { readRoom(view.room, full = true) }) {
        val journal = journalFor(view.room)
        requireGroup(journal.value.outbox == delivery, CHANGED)
        val latest = if (view.room.hosted) hosted.load(view.room, refresh = true) else driver?.load(view.room) ?: refuse(CHANGED)
        requireGroup(delivery.identity == latest.room.identity, CHANGED)
        if (delivery.found(latest.entries)) {
            if (view.room.hosted) journal.accepted(delivery)
            else (driver ?: refuse(CHANGED)).recoverDelivery(view.room, delivery)
            notice = "Delivery confirmed."
        } else notice = "No receipt in the loaded history. Retry only after checking the room."
    }

    fun endTracking(view: GroupView, seen: RoomBook) = action(after = { readRoom(view.room, full = true) }) {
        val r = view.room
        requireGroup(r.key == currentKey && stored, CHANGED)
        journalFor(r).update { latest ->
            requireGroup(latest.waiting == seen.waiting && latest.plan == seen.plan &&
                latest.outbox == seen.outbox, CHANGED)
            // Leave old session bindings intact. A changed baseline will block reusing a stale session.
            latest.copy(plan = null, waiting = null, outbox = null)
                .note(if (seen.waiting != null || seen.outbox != null) "Stopped tracking on this device"
                    else "Discussion finished on this device")
        }
    }

    fun continuePlan(before: GroupView, plan: RoundPlan) = action(true, { readRoom(before.room, full = true) }) {
        panel = null
        (driver ?: refuse(CHANGED)).continuePlan(before, plan)
    }

    fun checkTurn(before: GroupView) = action(true, { readRoom(before.room, full = true) }) {
        (driver ?: refuse(CHANGED)).check(before)
    }

    fun decide(view: GroupView, item: Decision, answer: String) =
        action(!view.room.hosted, { readRoom(view.room, full = true) }) {
            panel = null
            if (view.room.hosted) gateway.changing { hosted.decide(view, item, answer) }
            else (driver ?: refuse(CHANGED)).decide(view, item, answer)
        }

    fun stop(view: GroupView) {
        if (stopping || busy && !interruptible || !foreground || closed) return
        stopping = true
        busy = true
        interruptible = false
        loadingJob?.cancel()
        val previous = command
        previous?.cancel()
        command = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                previous?.join()
                issue = ""
                if (view.room.hosted) gateway.changing { hosted.stop(view) }
                else (driver ?: refuse(CHANGED)).stop(view)
                readRoom(view.room, full = true)
                stale = false
                notice = if (book.waiting == null) "Stopped." else "Stop requested."
            } catch (e: Exception) {
                issue = e.groupWords("Stop was requested here. Hermes didn’t confirm it.")
                stale = true
            } finally {
                stopping = false
                busy = false
            }
        }
    }

    fun openMember(view: GroupView, member: Seat, open: (String, String) -> Boolean) = action(after = {
        if (!open(view.room.key, member.profile)) issue = "This Bot’s chat is no longer available."
    }) {
        requireGroup(stored && member.canDrive && member.binding.isNotBlank() &&
            room?.key == view.room.key && room?.member(member.id) == member, CHANGED)
        val profile = gateway.registry().bot(member.profile)
        requireGroup(profile != null && !profile.hidden && profile.binding == member.binding, CHANGED)
        saveDraft(now = true)
        saving?.join()
        requireGroup(book.draft == draft, STORAGE_ERROR)
    }

    fun resume(view: GroupView) = action(after = { readRoom(view.room, full = true) }) {
        gateway.changing { hosted.resume(view) }
    }

    private fun change(view: GroupView, work: suspend () -> Unit) = action(after = {
        onRoomsChanged()
        readRoom(view.room, full = true)
        notice = "Group updated."
    }) {
        requireGroup(view.room.key == currentKey && book.waiting == null && book.plan == null && book.outbox == null, BUSY)
        gateway.changing { work() }
    }

    private suspend fun saveLocalPhoto(room: GroupRoom, picture: String?) {
        gateway.guard()
        val local = openBook(room) ?: refuse(STORAGE_ERROR)
        local.update { it.withHostedPhoto(picture) }
    }

    fun rename(view: GroupView, name: String, picture: String?) {
        val room = view.room
        if (!room.hosted) {
            change(view) { repository.editApp(view, name = name, picture = picture) }
            return
        }
        // Save after a successful rename so a local failure cannot replay the server write.
        val renamed = name != room.name
        if (!writable) return
        action(after = {
            if (renamed) {
                onRoomsChanged()
                readRoom(room, full = true)
            }
            if (bookFor(room).hostedPhoto != picture) {
                try { saveLocalPhoto(room, picture) }
                catch (cancel: CancellationException) { throw cancel }
                catch (_: Exception) {
                    issue = if (renamed) "The name changed. Couldn’t save the photo on this device." else STORAGE_ERROR
                    return@action
                }
            }
            notice = "Group updated."
        }) {
            requireGroup(stored && current?.writable == true && room.key == currentKey && room.ownerBinding == current?.room?.ownerBinding &&
                book.waiting == null && book.plan == null && book.outbox == null, BUSY)
            if (renamed) gateway.changing { hosted.rename(view, name) }
        }
    }
    fun applyMembership(review: List<BotMembership>) = action(after = {
        onRoomsChanged()
        list()
        notice = if (review.size == 1) "Group updated." else "Updated ${review.size} groups."
    }) {
        // Once confirmed the sheet is single-use, including on partial or uncertain delivery.
        panel = null
        requireGroup(!hasRoom && review.isNotEmpty() && review.all { it.bot.profile == selected } &&
            review.distinctBy { it.room.key }.size == review.size &&
            (review.size == 1 || review.none { it.adding }), CHANGED)
        gateway.changing {
            val fresh = repository.index()
            val changes = review.map { request ->
                val room = request.room
                val journal = openBook(room) ?: refuse(STORAGE_ERROR)
                val local = journal.value
                requireGroup(local.outbox == null && local.waiting == null && local.plan == null, BUSY)
                val view = if (room.hosted) hosted.load(room, refresh = true)
                    else GroupDriver(repository, journal) {}.load(room)
                view to request.updated(fresh, view)
            }
            for ((index, change) in changes.withIndex()) {
                gateway.guard()
                val (view, seats) = change
                try {
                    if (view.room.hosted) hosted.updateMembers(view, seats)
                    else repository.editApp(view, picked = seats)
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (error: Exception) {
                    if (index == 0) throw error
                    refuse("Confirmed $index of ${changes.size} changes. Refresh to check the remaining groups.")
                }
            }
        }
    }

    fun members(view: GroupView, seats: List<Seat>) = change(view) {
        if (view.room.hosted) hosted.updateMembers(view, seats) else repository.editApp(view, picked = seats)
    }
    fun context(view: GroupView, value: GroupContext) = change(view) { hosted.context(view, value) }
    fun detection(view: GroupView, detect: Boolean) = change(view) { repository.editApp(view, detect = detect) }
    suspend fun readMode(view: GroupView, seat: Seat) = hosted.approvalMode(view, seat)
    fun mode(view: GroupView, seat: Seat, was: String, value: String) = change(view) {
        hosted.approvalMode(view, seat, was, value)
    }
    fun disband(view: GroupView, name: String) = action(after = {
        val key = currentKey
        currentKey = ""
        current = null
        driver = null
        restore(Draft())
        pane = GroupPane.Conversation
        directory = directory?.let { it.copy(rooms = it.rooms.filterNot { r -> r.key == key }) }
        onRoomsChanged()
        list()
        notice = "Group disbanded."
    }) {
        saving?.cancelAndJoin()
        requireGroup(view.room.key == currentKey && !draft.present && book.outbox == null && book.waiting == null &&
            book.plan == null && name == view.room.name, CHANGED)
        gateway.changing {
            if (view.room.hosted) hosted.disband(view, name) else repository.editApp(view, disband = true)
        }
        journalFor(view.room).update { RoomBook() }
        if (muted.remove(view.room.muteKey()) != null) storage.write(view.room.muteKey(), RoomBook())
    }
}
