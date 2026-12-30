package com.hqbot.android.claw

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import okio.utf8Size
import org.json.JSONObject
import java.io.Closeable
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * One endpoint, device and authenticated socket per account. Use a new instance after close().
 *
 * Initial encrypted credentials contain exactly one string token, password or bootstrapToken.
 * A pending key lives only in this instance. Retry connect() after PAIRING_REQUIRED without closing.
 * On enrollment or rotation, save must atomically REPLACE the encrypted record with the supplied
 * {base, privateKey, deviceId, deviceToken, scopes, tlsFingerprint?}. The key is unpadded base64url
 * Ed25519 PKCS#8, deviceId is SHA-256 hex of its public key. Keep the entire record local. For an
 * explicit re-enrollment keep base, privateKey, deviceId and any pin, replacing deviceToken and
 * scopes with the new sign-in credential. A pin is a SHA-256 leaf certificate fingerprint.
 *
 * Callbacks run off the UI thread. save is synchronous and must throw if persistence failed.
 * onEvent receives protocol events, including ticks and read-only approval notices. Use
 * chat.onUpdate for display-ready conversation updates. onDisconnect receives a safe explanation
 * only after a ready socket is lost. The owner reconnects and reloads history. No write is replayed.
 */
class ClawClient internal constructor(
    base: String,
    credentials: JSONObject,
    private val save: (JSONObject) -> Unit,
    private val onEvent: (String, JSONObject) -> Unit,
    private val onDisconnect: (String) -> Unit,
    private val factory: WebSocket.Factory?,
    private val timeoutMs: Long,
    private val saveChecked: (JSONObject, () -> Boolean) -> Boolean,
    private val onDisconnectError: ((ClawException) -> Unit)?,
    internal val readOnly: Boolean = false,
) : Closeable {
    internal constructor(
        base: String,
        credentials: JSONObject,
        save: (JSONObject) -> Unit,
        onEvent: (String, JSONObject) -> Unit,
        onDisconnect: (String) -> Unit,
        factory: WebSocket.Factory?,
        timeoutMs: Long,
    ) : this(
        base, credentials, save, onEvent, onDisconnect, factory, timeoutMs,
        saveChecked = { data, commit -> save(data); commit() },
        onDisconnectError = null,
    )

    constructor(
        base: String,
        credentials: JSONObject,
        save: (JSONObject) -> Unit,
        onEvent: (String, JSONObject) -> Unit,
        onDisconnect: (String) -> Unit,
    ) : this(base, credentials, save, onEvent, onDisconnect, null, 30_000L)

    private companion object {
        val http by lazy {
            OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .connectTimeout(30, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .pingInterval(20, TimeUnit.SECONDS)
                .build()
        }
    }

    private class Link(val epoch: Long) {
        val opening = CompletableDeferred<String>()
        val pending = mutableMapOf<String, CompletableDeferred<JSONObject>>()
        var socket: WebSocket? = null
        var handshake: ClawHandshake? = null
        var waiters = 0
        var connectId: String? = null
        var sequence: Long? = null
        var watchdog: Job? = null
        var deadlineNs = 0L
        var completingHandshake = false
        val bufferedFrames = mutableListOf<JSONObject>()

        fun heartbeat(ms: Long) {
            deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ms)
        }
    }

    internal val lock = Any()
    private val handshakeLock = Any()
    private val endpoint = ClawSetup.endpoint(base)
    private var enrollment: JSONObject? = try {
        JSONObject(credentials.toString())
    } catch (_: Exception) {
        invalidCredentials()
    }
    private val timers = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var device: ClawDevice? = null
    private var serial = 0L
    private var active: Link? = null
    private var closed = false

    val chat = ClawChat(this)
    private val terminals = com.hqbot.android.clawlive.TerminalRelay()

    internal fun liveView(agent: String, current: () -> Boolean): com.hqbot.android.clawlive.LiveConnection =
        synchronized(lock) {
            val link = active ?: notConnected()
            val pin = link.handshake?.device?.fingerprint
            com.hqbot.android.clawlive.LiveConnection(this, link.epoch, agent, current, terminals,
                endpoint, (factory ?: http) as? OkHttpClient, pin)
        }
    val ready: Boolean get() = synchronized(lock) { active?.handshake != null }
    internal val administrator get() = synchronized(lock) { active?.handshake?.administrator == true }
    internal val channelChecks get() = synchronized(lock) { !readOnly && active?.handshake?.channelChecks == true }
    internal val thisDevice: String get() = synchronized(lock) { active?.handshake?.device?.id.orEmpty() }
    internal val epoch: Long get() = synchronized(lock) { active?.takeIf { it.handshake != null }?.epoch ?: notConnected() }

    /** Includes both the live scope and advertised method checks. */
    fun can(method: String): Boolean = synchronized(lock) {
        (!readOnly || ClawProtocol.observation(method)) &&
            active?.handshake?.let { it.supports(method) && it.allowed(method) } == true
    }

    fun advertises(method: String): Boolean = synchronized(lock) {
        active?.handshake?.methods?.contains(method) == true
    }

    fun supportsEvent(name: String): Boolean = synchronized(lock) {
        active?.handshake?.events?.let { it.isEmpty() || name in it } == true
    }

    internal fun attachmentLimits(): Pair<Int, Int> = synchronized(lock) {
        val hello = active?.handshake ?: notConnected()
        val policy = hello.hello.optJSONObject("policy")?.optJSONObject("attachments")
        val file = policy.limit("maxBytes", hello.maxPayload, hello.maxPayload)
        file to policy.limit("maxImageBytes", minOf(file, 6 * MIB), file)
    }

    /** Concurrent callers share the same handshake. Each gets a separate credential-free snapshot. */
    suspend fun connect(): JSONObject = withContext(Dispatchers.IO) {
        ensureActive()
        val (existing, pendingCreds, needDevice) = synchronized(lock) {
            if (closed) notConnected()
            val current = active
            if (current != null) Triple(current.also { it.waiters++ }, null, false)
            else {
                val creds = if (device == null) (enrollment ?: invalidCredentials()) else null
                Triple(null, creds, device == null)
            }
        }
        val link = existing ?: start(pendingCreds, needDevice)
        try {
            val snapshot = link.opening.await()
            synchronized(lock) { if (active !== link) throw connectionLost() }
            JSONObject(snapshot)
        } finally {
            synchronized(lock) {
                link.waiters--
                if (link.waiters == 0 && link.handshake == null && active === link) {
                    disconnect(link, connectionLost(), notify = false)
                }
            }
        }
    }

    private fun start(pendingCreds: JSONObject?, needDevice: Boolean): Link {
        val preparedDevice = if (needDevice) ClawDevice.read(endpoint, pendingCreds ?: invalidCredentials()) else null
        val socketFactory = factory ?: http
        val request = Request.Builder().url(endpoint).build()
        val link = synchronized(lock) {
            if (closed) notConnected()
            active?.let {
                it.waiters++
                return it
            }
            if (device == null) {
                device = preparedDevice ?: invalidCredentials()
                enrollment = null
            }
            Link(++serial).also {
                active = it
                it.waiters++
                it.heartbeat(timeoutMs)
            }
        }
        val socket = try {
            socketFactory.newWebSocket(request, Listener(link))
        } catch (_: Exception) {
            disconnect(link, connectFailed(), notify = false)
            throw connectFailed()
        }
        val keep = synchronized(lock) {
            if (active === link && !closed) {
                link.socket = socket
                watch(link)
                true
            } else false
        }
        if (!keep) socket.cancel()
        return link
    }

    private fun watch(link: Link) {
        link.watchdog?.cancel()
        link.watchdog = timers.launch {
            while (true) {
                val remaining = synchronized(lock) {
                    if (active !== link) return@launch
                    link.deadlineNs - System.nanoTime()
                }
                if (remaining <= 0L) {
                    val error = ClawException("TIMEOUT", "OpenClaw didn’t respond. Check the connection and try again.")
                    if (disconnect(link, error, onlyIfExpired = true)) return@launch
                } else {
                    delay(maxOf(1L, TimeUnit.NANOSECONDS.toMillis(remaining)))
                }
            }
        }
    }

    /**
     * Low-level protocol call. Diagnostic and credential fields are removed. Arrays use "items",
     * scalars use "value". A missing chat.send deliver flag defaults to false.
     * Prefer chat for session ownership, model validation, run tracking and uncertain-send handling.
     */
    suspend fun rpc(method: String, params: JSONObject = JSONObject()): JSONObject {
        if (method in setOf("question.resolve", "config.patch", "webSearch.test") ||
            method in com.hqbot.android.clawlive.liveManagement ||
            method == com.hqbot.android.clawpages.CARETAKER ||
            method == com.hqbot.android.clawfiles.SAVE_AGENT_FILE ||
            method in com.hqbot.android.clawtheme.themeWriteScopes ||
            method in com.hqbot.android.clawvoice.voiceWriteScopes ||
            method in com.hqbot.android.clawboard.boardWriteScopes ||
            method in com.hqbot.android.clawcron.cronWriteScopes ||
            method in com.hqbot.android.clawcatalog.catalogWriteScopes ||
            method in com.hqbot.android.clawdevices.deviceWriteScopes ||
            method in com.hqbot.android.clawimport.importMutations ||
            method.startsWith("sessions.companion.")) forbidden()
        return pageResult(method, params)
    }

    internal suspend fun sideRequest(action: String, params: JSONObject, checkCurrent: () -> Unit = {}): JSONObject {
        if (action !in setOf("ask", "state", "reset")) forbidden()
        return pageResult("sessions.companion." + action, params, checkCurrent = checkCurrent)
    }

    internal suspend fun submitSearch(change: com.hqbot.android.ReviewedSearch, current: () -> Boolean): JSONObject {
        if (!current()) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun saveFile(change: com.hqbot.android.clawfiles.ReviewedFile): JSONObject {
        if (!change.current()) forbidden()
        return pageResult(com.hqbot.android.clawfiles.SAVE_AGENT_FILE, change.consume()) {
            if (!change.current()) forbidden()
        }
    }

    internal suspend fun caretaker(call: com.hqbot.android.clawpages.ReviewedCaretaker): JSONObject {
        if (!call.current()) forbidden()
        return pageResult(com.hqbot.android.clawpages.CARETAKER, call.consume()) { if (!call.current()) forbidden() }
    }

    internal suspend fun submitTheme(change: com.hqbot.android.clawtheme.ReviewedTheme,
                                     current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawtheme.themeWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitVoice(change: com.hqbot.android.clawvoice.ReviewedVoice,
                                      current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawvoice.voiceWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitBoard(change: com.hqbot.android.clawboard.ReviewedBoardAction,
                                      current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawboard.boardWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitCron(change: com.hqbot.android.clawcron.ReviewedCron,
                                      current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawcron.cronWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitMcp(change: com.hqbot.android.clawmcp.ReviewedMcp,
                                      current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawmcp.mcpWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitCatalog(change: com.hqbot.android.clawcatalog.ReviewedCatalogAction,
                                       current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawcatalog.catalogWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitDevice(change: com.hqbot.android.clawdevices.ReviewedDevice, current: () -> Boolean): JSONObject {
        if (!current() || change.method !in com.hqbot.android.clawdevices.deviceWriteScopes) forbidden()
        return pageResult(change.method, change.consume()) { if (!current()) forbidden() }
    }

    internal suspend fun submitImport(change: com.hqbot.android.clawimport.ReviewedImport): JSONObject {
        if (change.method !in com.hqbot.android.clawimport.importMutations || !change.current()) forbidden()
        return pageResult(change.method, change.consume()) { if (!change.current()) forbidden() }
    }

    internal suspend fun fixedChoices(params: JSONObject, current: () -> Boolean): JSONObject {
        if (!current()) forbidden()
        return pageResult("question.resolve", params) { if (!current()) forbidden() }
    }

    internal suspend fun checkChannel(change: com.hqbot.android.clawchannels.ReviewedChannelCheck,
                                      current: () -> Boolean): JSONObject {
        if (!current() || !channelChecks) forbidden()
        return pageResult(change.method, JSONObject(), change) { if (!current() || !channelChecks) forbidden() }
    }

    private suspend fun pageResult(method: String, params: JSONObject,
                                   check: com.hqbot.android.clawchannels.ReviewedChannelCheck? = null,
                                   checkCurrent: () -> Unit = {}): JSONObject {
        val current = epoch
        val reply = request(current, method, params, checkCurrent = checkCurrent, channelCheck = check)
        val safe = withContext(Dispatchers.Default) { ClawCodec.rpcPayload(reply) }
        synchronized(lock) { if (active?.epoch != current) throw connectionLost() }
        return safe
    }

    internal suspend fun request(
        expectedEpoch: Long,
        method: String,
        params: JSONObject,
        checkCurrent: () -> Unit = {},
        channelCheck: com.hqbot.android.clawchannels.ReviewedChannelCheck? = null,
        onSent: () -> Unit = {},
    ): JSONObject = withContext(Dispatchers.IO) {
        ensureActive()
        val id = UUID.randomUUID().toString()
        val waiting = CompletableDeferred<JSONObject>()
        val link = synchronized(lock) {
            val link = active ?: notConnected()
            if (link.epoch != expectedEpoch) throw connectionLost()
            val hello = link.handshake ?: notConnected()
            if (!hello.supports(method)) unavailable()
            if (!hello.allowed(method)) forbidden(accountAuth = true)
            if (readOnly && !ClawProtocol.observation(method))
                throw ClawException("READ_ONLY", com.hqbot.android.READ_ONLY_MESSAGE)
            link
        }
        val message = try {
            val body = when {
                channelCheck != null -> {
                    if (method != "channels.status" || !channelChecks || params.length() != 0) forbidden()
                    channelCheck.consume()
                }
                method == "chat.send" && !params.has("deliver") -> JSONObject(params.toString()).put("deliver", false)
                else -> params
            }
            if (channelCheck == null) ClawProtocol.checkParams(method, body)
            ClawProtocol.request(id, method, body)
        } catch (e: ClawException) {
            throw e
        } catch (_: Exception) {
            invalidRequest()
        }
        val bytes = message.utf8Size()
        val sent = synchronized(lock) {
            ensureActive()
            if (active !== link) throw connectionLost()
            val hello = link.handshake ?: notConnected()
            val socket = link.socket ?: notConnected()
            if (bytes > hello.maxPayload) tooLarge()
            if (link.pending.size >= 256 || socket.queueSize() + bytes > hello.maxBuffered)
                throw ClawException("BUSY", "OpenClaw is still receiving data. Wait a moment and try again.")
            checkCurrent()
            link.pending[id] = waiting
            val enqueued = try {
                socket.send(message)
            } catch (_: Exception) {
                false
            }
            if (enqueued) onSent()
            else link.pending.remove(id)
            enqueued
        }
        if (!sent) {
            disconnect(link, connectionLost())
            throw connectionLost()
        }
        try {
            val timeout = when (method) {
                "channels.status" -> if (channelCheck != null) 36_000L else timeoutMs
                "sessions.companion.ask" -> timeoutMs * 2
                com.hqbot.android.clawpages.CARETAKER -> 125_000L
                "skills.install", "plugins.install", com.hqbot.android.clawimport.IMPORT -> 120_000L
                com.hqbot.android.clawimport.BACKFILL -> 60_000L
                com.hqbot.android.clawimport.ROLLBACK, com.hqbot.android.clawimport.PREVIEW -> 45_000L
                else -> timeoutMs
            }
            val result = withTimeoutOrNull(timeout) { waiting.await() }
                ?: throw ClawException("TIMEOUT", "OpenClaw didn’t confirm the request in time.")
            synchronized(lock) { if (active !== link) throw connectionLost() }
            result
        } finally {
            synchronized(lock) { link.pending.remove(id) }
        }
    }

    private inner class Listener(private val link: Link) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            var cancelSocket = false
            val pin = synchronized(lock) {
                if (active !== link || closed) {
                    cancelSocket = true
                    null
                } else {
                    if (link.socket == null) link.socket = webSocket
                    device?.fingerprint
                }
            }
            if (cancelSocket) {
                webSocket.cancel()
                return
            }
            if (pin == null) return
            val fingerprint = try {
                response.handshake?.peerCertificates?.firstOrNull()?.encoded?.toByteString()
                    ?.sha256()?.hex()?.uppercase()?.chunked(2)?.joinToString(":")
            } catch (_: Exception) {
                null
            }
            if (pin != fingerprint) {
                disconnect(link, ClawException("CERTIFICATE_MISMATCH", "The OpenClaw certificate changed. Check the gateway."))
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (bytes.size > 64 * MIB) {
                disconnect(link, connectionLost())
                return
            }
            val text = try {
                bytes.toByteArray().decodeToString(throwOnInvalidSequence = true)
            } catch (_: Exception) {
                disconnect(link, connectionLost())
                return
            }
            onMessage(webSocket, text)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val mode = synchronized(lock) {
                if (active !== link) return
                when {
                    link.completingHandshake -> 1
                    link.handshake != null -> 2
                    else -> 0
                }
            }
            try {
                if (text.utf8Size() > 64L * MIB) protocolError()
                val frame = ClawProtocol.decode(text)
                when (mode) {
                    0 -> handshake(link, webSocket, frame)
                    1 -> {
                        val dispatchNow = synchronized(lock) {
                            if (active !== link) return
                            if (link.completingHandshake) {
                                if (link.bufferedFrames.size >= 1024) throw connectionLost()
                                link.bufferedFrames.add(frame)
                                false
                            } else link.handshake != null
                        }
                        if (dispatchNow) dispatchFrame(link, frame)
                    }
                    else -> dispatchFrame(link, frame)
                }
            } catch (e: ClawException) {
                val ready = synchronized(lock) { link.handshake != null }
                val preserveReady = e.code in setOf(
                    "PROTOCOL_MISMATCH", "CERTIFICATE_MISMATCH", "UNAUTHORIZED", "PAIRING_REQUIRED",
                    "BOOTSTRAP_TOKEN_INVALID", "DEVICE_TOKEN_REQUIRED", "INVALID_CREDENTIALS",
                    "SAVE_FAILED", "INVALID_ADDRESS",
                ) || e.accountAuth
                disconnect(link, if (ready && !preserveReady) connectionLost() else e)
            } catch (_: Exception) {
                val ready = synchronized(lock) { link.handshake != null }
                disconnect(link, if (ready) connectionLost() else connectFailed())
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = lost()
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost()
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = lost(t)

        private fun lost(cause: Throwable? = null) {
            val connected = synchronized(lock) { link.handshake != null }
            val error = when {
                isCertificateFailure(cause) ->
                    ClawException("CERTIFICATE_MISMATCH", "The OpenClaw certificate could not be verified. Check the gateway address and pin.")
                connected -> connectionLost()
                else -> connectFailed()
            }
            disconnect(link, error)
        }
    }

    private fun dispatchFrame(link: Link, frame: JSONObject) {
        when (frame.str("type")) {
            "res" -> response(link, frame)
            "event" -> event(link, frame)
            else -> throw connectionLost()
        }
    }

    private fun handshake(link: Link, socket: WebSocket, frame: JSONObject) {
        val identity: ClawDevice
        val payload: JSONObject
        synchronized(lock) {
            if (active !== link || closed) return
            identity = device ?: invalidCredentials()
            val id = link.connectId
            if (id == null) {
                if (frame.str("type") != "event" || frame.str("event") != "connect.challenge") protocolError()
                val requestId = UUID.randomUUID().toString()
                val params = identity.connectParams(frame.optJSONObject("payload") ?: JSONObject())
                link.connectId = requestId
                if (!socket.send(ClawProtocol.request(requestId, "connect", params))) throw connectFailed()
                return
            }
            if (frame.str("type") != "res" || frame.str("id") != id) protocolError()
            when (frame.flag("ok")) {
                false -> throw gatewayError(frame.optJSONObject("error"), true)
                null -> protocolError()
                true -> Unit
            }
            payload = frame.optJSONObject("payload") ?: protocolError()
        }
        val (accepted, record) = identity.prepare(payload)
        fun isValid() = synchronized(lock) { active === link && !closed && link.handshake == null && device === identity }
        val publishLocked = {
            synchronized(lock) {
                if (active !== link || closed || link.handshake != null || device !== identity) false
                else {
                    device = accepted.device
                    link.handshake = accepted
                    link.heartbeat(accepted.silenceMs)
                    watch(link)
                    true
                }
            }
        }
        if (record == null) {
            synchronized(handshakeLock) {
                if (!isValid()) return
                if (!publishLocked()) return
                link.opening.complete(accepted.hello.toString())
            }
            return
        }
        // Offload credential persistence off OkHttp's WebSocket reader thread so disk contention
        // cannot stall socket reads or heartbeats while preserving strict FIFO frame delivery.
        val started = synchronized(lock) {
            if (active !== link || closed || link.handshake != null || link.completingHandshake || device !== identity) false
            else {
                link.completingHandshake = true
                true
            }
        }
        if (!started) return
        timers.launch(Dispatchers.IO) {
            try {
                val committed = synchronized(handshakeLock) {
                    if (!isValid()) return@launch
                    try {
                        saveChecked(record, publishLocked)
                    } catch (e: ClawException) {
                        if (!isValid()) return@launch
                        throw e
                    } catch (_: Exception) {
                        if (!isValid()) return@launch
                        throw ClawException("SAVE_FAILED", "HQ couldn’t save the OpenClaw sign-in. Unlock local storage and try again.")
                    }
                }
                if (!committed) {
                    synchronized(lock) {
                        if (active === link && link.handshake == null) {
                            link.completingHandshake = false
                            link.bufferedFrames.clear()
                        }
                    }
                    return@launch
                }
                while (true) {
                    val buffered = synchronized(lock) {
                        if (active !== link) return@launch
                        if (link.bufferedFrames.isEmpty()) {
                            link.completingHandshake = false
                            null
                        } else {
                            link.bufferedFrames.removeAt(0)
                        }
                    } ?: break
                    dispatchFrame(link, buffered)
                }
                link.opening.complete(accepted.hello.toString())
            } catch (e: ClawException) {
                val ready = synchronized(lock) { link.handshake != null }
                val preserveReady = e.code in setOf(
                    "PROTOCOL_MISMATCH", "CERTIFICATE_MISMATCH", "UNAUTHORIZED", "PAIRING_REQUIRED",
                    "BOOTSTRAP_TOKEN_INVALID", "DEVICE_TOKEN_REQUIRED", "INVALID_CREDENTIALS",
                    "SAVE_FAILED", "INVALID_ADDRESS",
                ) || e.accountAuth
                disconnect(link, if (ready && !preserveReady) connectionLost() else e)
            } catch (_: Exception) {
                val ready = synchronized(lock) { link.handshake != null }
                disconnect(link, if (ready) connectionLost() else connectFailed())
            }
        }
    }

    private fun response(link: Link, frame: JSONObject) {
        val id = frame.str("id")
        synchronized(lock) {
            if (active !== link || id !in link.pending) return
        }
        val ok = frame.flag("ok") ?: throw connectionLost()
        val result = if (ok) frame.payload("payload") else null
        val error = if (!ok) gatewayError(frame.optJSONObject("error"), false) else null
        val waiter = synchronized(lock) {
            if (active !== link) return
            val pending = link.pending.remove(id) ?: return // cancelled during decoding
            link.heartbeat(link.handshake!!.silenceMs)
            pending
        }
        if (error != null) waiter.completeExceptionally(error) else waiter.complete(result!!)
    }

    private fun event(link: Link, frame: JSONObject) {
        val name = frame.str("event")
        if (name.isEmpty() || name == "connect.challenge") throw connectionLost()
        val payload = frame.payload("payload")
        val seq = frame.number("seq")
        if (frame.has("seq") && seq == null) throw connectionLost()
        val gap = synchronized(lock) {
            if (active !== link) return
            link.heartbeat(link.handshake!!.silenceMs)
            val prev = link.sequence
            if (prev != null && seq != null && seq <= prev) return
            if (seq != null) link.sequence = seq
            seq != null && prev != null && seq > prev + 1
        }
        // Terminal text belongs exclusively to a foreground live view. It must never reach
        // chat callbacks, approval previews, the event log or a later account.
        if (!gap && (name == "terminal.data" || name == "terminal.exit")) {
            // Frame seq counts all gateway events. Only payload.seq measures terminal text.
            terminals.receive(link.epoch, name, payload)
            return
        }
        // On a gap a terminal result can settle the open turn. Deltas must be rebuilt from history.
        if (!gap || (name == "chat" && payload.str("state") in terminalStates)) {
            val update = synchronized(lock) {
                if (active !== link) return
                chat.receive(name, payload)
            }
            if (update != null && synchronized(lock) { active === link }) deliver { chat.onUpdate(update) }
            if (synchronized(lock) { active === link }) {
                val safe = ClawCodec.eventPayload(name, payload)
                deliver { onEvent(name, safe) }
            }
        }
        if (gap) disconnect(link, ClawException("EVENT_GAP", "OpenClaw missed updates. Reconnect to reload chat history."))
    }

    private fun deliver(callback: () -> Unit) {
        try {
            callback()
        } catch (_: Exception) {
            // A consumer failure must never expose callback details through OkHttp or reissue a request.
        }
    }

    private fun disconnect(
        link: Link,
        error: ClawException,
        notify: Boolean = true,
        onlyIfExpired: Boolean = false,
    ): Boolean {
        val pending: List<CompletableDeferred<JSONObject>>
        val report: Boolean
        synchronized(lock) {
            if (active !== link) return true
            if (onlyIfExpired && link.deadlineNs > System.nanoTime()) return false
            active = null
            report = notify && !closed && link.handshake != null
            link.watchdog?.cancel()
            link.completingHandshake = false
            link.bufferedFrames.clear()
            pending = link.pending.values.toList()
            link.pending.clear()
            chat.reset()
        }
        terminals.clear(link.epoch)
        link.socket?.cancel()
        link.opening.completeExceptionally(error)
        pending.forEach { it.completeExceptionally(connectionLost()) }
        if (report && synchronized(lock) { !closed && serial == link.epoch }) {
            val handler = onDisconnectError
            if (handler != null) deliver { handler(error) }
            else deliver { onDisconnect(error.message ?: "OpenClaw disconnected.") }
        }
        return true
    }

    /** Quietly close the active socket when backgrounded without retiring device credentials. */
    internal fun suspendConnection() {
        val current = synchronized(lock) { active } ?: return
        disconnect(current, connectionLost(), notify = false)
    }

    override fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            device = null
            enrollment = null
            active?.let { disconnect(it, connectionLost(), notify = false) }
        }
        timers.cancel()
    }
}
