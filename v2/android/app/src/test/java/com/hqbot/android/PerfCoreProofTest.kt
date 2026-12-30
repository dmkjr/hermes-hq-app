package com.hqbot.android

import android.app.Application
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.hqbot.android.claw.ClawClient
import com.hqbot.android.claw.ClawFixture
import com.hqbot.android.claw.ClawStream
import com.hqbot.android.claw.ClawSession
import com.hqbot.android.claw.hello
import com.hqbot.android.work.rememberJobBadge
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Deterministic proof tests for Android Core Engine performance findings:
 * A-1, A-2, A-3, A-4, A-5, A-8, A-13, A-14 (BotPreviews + Conversation keys).
 * All accounts, tokens, bots, chats and payloads are purely fictional.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PerfCoreProofTest {
    @get:Rule
    val compose = createComposeRule()

    private lateinit var server: MockWebServer
    private lateinit var client: OkHttpClient
    private lateinit var base: String
    private val models = mutableListOf<HqModel>()

    private val cookieCredentials = obj(
        "provider" to "demo",
        "user" to "fictional",
        "cookies" to obj("hermes_session_at" to "demo-cookie"),
    )
    private val bearerCredentials = obj(
        "provider" to "demo",
        "user" to "fictional",
        "token" to "demo-token",
        "refresh" to "demo-refresh",
    )
    private val samplePhoto = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=="

    private class CountingStore : LocalStore {
        val data = ConcurrentHashMap<String, JSONObject>()
        val binary = ConcurrentHashMap<String, ByteArray>()
        val writes = CopyOnWriteArrayList<String>()
        val writeCounts = ConcurrentHashMap<String, AtomicInteger>()

        override fun read(key: String): JSONObject? = data[key]?.copyObject()
        override fun write(key: String, data: JSONObject) {
            this.data[key] = data.copyObject()
            writes.add(key)
            writeCounts.computeIfAbsent(key) { AtomicInteger() }.incrementAndGet()
        }
        override fun remove(key: String) {
            data.remove(key)
            binary.remove(key)
        }
        override fun readBinary(key: String): ByteArray? = binary[key]?.copyOf()
        override fun writeBinary(key: String, data: ByteArray) {
            binary[key] = data.copyOf()
            writes.add(key)
            writeCounts.computeIfAbsent(key) { AtomicInteger() }.incrementAndGet()
        }
        override fun removeHistory(account: String, legacy: Collection<String>) {
            data.keys.removeIf { it.startsWith("$account/history/") }
        }
        override fun removeAccount(account: String) {
            data.keys.removeIf { it.startsWith("$account/") }
            binary.keys.removeIf { it.startsWith("$account/") }
        }
        fun resetCounts() {
            writes.clear()
            writeCounts.clear()
        }
        fun countOf(key: String): Int = writeCounts[key]?.get() ?: 0
    }

    private fun jsonReply(body: String = "{}") =
        MockResponse().setHeader("Content-Type", "application/json").setBody(body)

    private fun app(): Application = RuntimeEnvironment.getApplication()

    private fun pumpMain(ms: Long = 100) {
        val step = 20L
        var remaining = ms
        while (remaining > 0) {
            val slice = minOf(step, remaining)
            Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(slice))
            Thread.sleep(slice)
            remaining -= slice
        }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    private fun awaitMain(timeoutMs: Long = 8_000, message: () -> String = { "Timed out waiting for condition after ${timeoutMs}ms" }, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(15))
            if (condition()) return
            Thread.sleep(15)
        }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(message(), condition())
    }

    private fun drainStoreDispatcher() = runBlocking {
        withContext(storeDispatcher) { }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
    }

    private fun seedHermesStore(
        store: CountingStore,
        accountKey: String = "acct-studio",
        prefs: JSONObject = obj(),
        credentials: JSONObject = bearerCredentials,
    ): Account {
        val account = Account(accountKey, "Studio", base, Engine.HERMES, "fictional")
        store.write("directory", obj("current" to accountKey, "accounts" to JSONArray().put(account.json())))
        store.write("$accountKey/login", credentials)
        store.write("$accountKey/prefs", prefs)
        store.resetCounts()
        return account
    }

    private fun startModel(
        store: LocalStore,
        httpClient: OkHttpClient = client,
        clawFactory: WebSocket.Factory? = null,
    ): HqModel {
        val model = HqModel(app(), store, httpClient, clawFactory)
        models.add(model)
        return model
    }

    private fun closeModel(model: HqModel) {
        runCatching {
            val m = model.javaClass.getDeclaredMethod("onCleared")
            m.isAccessible = true
            m.invoke(model)
        }
    }

    @Before
    fun setup() {
        val cert = HeldCertificate.Builder().commonName("localhost").addSubjectAlternativeName("localhost").build()
        val identity = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val trust = HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate).build()
        server = MockWebServer()
        server.useHttps(identity.sslSocketFactory(), false)
        server.start()
        base = server.url("/hq").toString().trimEnd('/')
        client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .sslSocketFactory(trust.sslSocketFactory(), trust.trustManager)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(10, TimeUnit.SECONDS)
            .callTimeout(15, TimeUnit.SECONDS)
            .pingInterval(25, TimeUnit.SECONDS)
            .build()
    }

    @After
    fun teardown() {
        models.forEach(::closeModel)
        models.clear()
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
        runCatching { server.shutdown() }
    }

    private class HermesHarness(
        val botsPayload: () -> JSONArray,
        val sessionsPayload: () -> JSONArray,
        val onHttp: (RecordedRequest) -> MockResponse? = { null },
        val onRpc: (String, JSONObject, WebSocket, Any) -> JSONObject? = { _, _, _, _ -> null },
    ) {
        val sockets = CopyOnWriteArrayList<WebSocket>()
        val closedSockets = AtomicInteger(0)
        val openSockets = AtomicInteger(0)
        val profilesListCalls = AtomicInteger(0)
        val sessionsCalls = AtomicInteger(0)
        val avatarCalls = AtomicInteger(0)
        val tasksCalls = AtomicInteger(0)
        val jobsCalls = AtomicInteger(0)
        val pluginsCalls = AtomicInteger(0)
        val inboxCalls = AtomicInteger(0)
        val wsByProfile = ConcurrentHashMap<String, WebSocket>()

        val dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                onHttp(request)?.let { return it }
                val path = request.path.orEmpty()
                return when {
                    path.startsWith("/hq/api/auth/ws-ticket") ->
                        MockResponse().setHeader("Content-Type", "application/json").setBody("""{"ticket":"ticket-demo"}""")
                    path.startsWith("/hq/api/ws") -> {
                        val profile = request.requestUrl?.queryParameter("profile") ?: "default"
                        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                            override fun onOpen(ws: WebSocket, response: Response) {
                                sockets.add(ws)
                                wsByProfile[profile] = ws
                                openSockets.incrementAndGet()
                                ws.send("""{"method":"event","params":{"type":"gateway.ready","payload":{"session_authority":false,"heartbeat":true}}}""")
                            }
                            override fun onMessage(ws: WebSocket, text: String) {
                                val msg = JSONObject(text)
                                val method = msg.text("method")
                                val id = msg.opt("id") ?: return
                                if (method.isBlank()) return
                                val params = msg.child("params")
                                val custom = onRpc(method, params, ws, id)
                                if (custom != null) {
                                    ws.send(obj("jsonrpc" to "2.0", "id" to id, "result" to custom).toString())
                                    return
                                }
                                val result = when (method) {
                                    "client.capabilities" -> obj("server_requests" to true)
                                    "gateway.ping" -> obj("ok" to true)
                                    "profiles.list" -> {
                                        profilesListCalls.incrementAndGet()
                                        obj("profiles" to botsPayload())
                                    }
                                    "profiles.get_asset" -> {
                                        avatarCalls.incrementAndGet()
                                        obj("name" to params.text("name"), "found" to true, "data" to "")
                                    }
                                    "session.resume" -> {
                                        val sid = params.text("session_id")
                                        obj(
                                            "session_id" to "rt-$sid",
                                            "stored_session_id" to sid,
                                            "profile" to profile,
                                            "messages" to JSONArray().put(obj("row_id" to 1, "role" to "user", "content" to "Hello")),
                                        )
                                    }
                                    else -> obj("ok" to true)
                                }
                                ws.send(obj("jsonrpc" to "2.0", "id" to id, "result" to result).toString())
                            }
                            override fun onClosing(ws: WebSocket, code: Int, reason: String) {
                                closedSockets.incrementAndGet()
                                ws.close(code, reason)
                            }
                            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                                // already counted in onClosing or close
                            }
                            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) {
                                closedSockets.incrementAndGet()
                            }
                        })
                    }
                    path.startsWith("/hq/api/profiles/sessions/sidebar") -> {
                        sessionsCalls.incrementAndGet()
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody(obj("recents" to obj("sessions" to sessionsPayload())).toString())
                    }
                    path.startsWith("/hq/api/plugins/hermes-hq-push/tasks/settings") -> {
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody("""{"enabled":true,"read_only":false}""")
                    }
                    path.startsWith("/hq/api/plugins/hermes-hq-push/tasks") -> {
                        tasksCalls.incrementAndGet()
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody("""{"enabled":true,"tasks":[],"goals":[],"sections":[]}""")
                    }
                    path.startsWith("/hq/api/cron/jobs") -> {
                        jobsCalls.incrementAndGet()
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody("""{"jobs":[]}""")
                    }
                    path.startsWith("/hq/api/cron/inbox") || path.contains("inbox") -> {
                        inboxCalls.incrementAndGet()
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody("""{"deliveries":[],"unread":0}""")
                    }
                    path.startsWith("/hq/api/dashboard/plugins") || path.startsWith("/hq/api/plugins") -> {
                        pluginsCalls.incrementAndGet()
                        MockResponse().setHeader("Content-Type", "application/json")
                            .setBody("""{"plugins":[],"pages":[]}""")
                    }
                    else -> MockResponse().setHeader("Content-Type", "application/json").setBody("{}")
                }
            }
        }
    }

    private fun defaultBots() = JSONArray()
        .put(obj("name" to "default", "display_name" to "Otto", "is_default" to true,
            "canonical_session" to obj("id" to "main-default", "profile" to "default", "hidden" to true)))
        .put(obj("name" to "ivy", "display_name" to "Ivy",
            "canonical_session" to obj("id" to "main-ivy", "profile" to "ivy", "hidden" to true)))

    private fun defaultSessions() = JSONArray()
        .put(obj("id" to "studio-1", "profile" to "default", "title" to "Studio", "last_active" to 1000))
        .put(obj("id" to "main-ivy", "profile" to "ivy", "title" to "Bot Chat", "hidden" to true, "last_active" to 900))

    // =========================================================================
    // A-1: Streaming token storm (coalescing + narrow state + root recomposition)
    // =========================================================================
    @Test
    fun a1_streamingDeltaBurstCoalescesAndSparesRootWrappers() {
        val harness = HermesHarness(botsPayload = ::defaultBots, sessionsPayload = ::defaultSessions)
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 2 }
        val ref = ThreadRef("default", "studio-1", "Studio")
        model.open(ref)
        awaitMain { model.chats[ref.key]?.runtime == "rt-studio-1" }

        val chatMutations = AtomicInteger(0)
        var appearanceRecomps = 0
        var teamRecomps = 0
        var usageRecomps = 0
        var dockRecomps = 0
        var measureActive = false

        val observer = Snapshot.registerApplyObserver { changed, _ ->
            if (measureActive && model.chats in changed) chatMutations.incrementAndGet()
        }
        try {
            compose.setContent {
                WithAppearance(model) {
                    SideEffect { if (measureActive) appearanceRecomps++ }
                    WithChatTeam(model) {
                        SideEffect { if (measureActive) teamRecomps++ }
                        WithUsage(model) {
                            SideEffect { if (measureActive) usageRecomps++ }
                            val dock = rememberDockActivity(model)
                            SideEffect {
                                if (measureActive) {
                                    @Suppress("UNUSED_VARIABLE")
                                    val ignored = dock.bots.count + dock.sessions.count
                                    dockRecomps++
                                }
                            }
                        }
                    }
                }
            }
            compose.waitForIdle()

            val ws = requireNotNull(harness.wsByProfile["default"])
            measureActive = true

            val deltaCount = 60
            val chunk = "word "
            for (i in 1..deltaCount) {
                ws.send(
                    obj(
                        "method" to "event",
                        "params" to obj(
                            "type" to "message.delta",
                            "session_id" to "rt-studio-1",
                            "seq" to i.toLong(),
                            "run_id" to "run-a1",
                            "payload" to obj("text" to chunk),
                        ),
                    ).toString()
                )
                Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(4))
                Thread.sleep(4)
                if (i % 2 == 0) compose.waitForIdle()
            }
            pumpMain(120)
            compose.waitForIdle()

            val mutationsDuringStream = chatMutations.get()
            val appearanceDuringStream = appearanceRecomps
            val teamDuringStream = teamRecomps
            val usageDuringStream = usageRecomps
            val dockDuringStream = dockRecomps
            measureActive = false

            ws.send(
                obj(
                    "method" to "event",
                    "params" to obj(
                        "type" to "message.complete",
                        "session_id" to "rt-studio-1",
                        "seq" to (deltaCount + 1).toLong(),
                        "run_id" to "run-a1",
                        "payload" to obj("text" to chunk.repeat(deltaCount)),
                    ),
                ).toString()
            )
            awaitMain {
                val snap = model.chats[ref.key]
                snap != null && !snap.running && snap.rows.lastOrNull()?.text == chunk.repeat(deltaCount)
            }

            println(
                "METRIC A-1: deltas=$deltaCount chatMapMutations=$mutationsDuringStream " +
                    "appearanceRecomps=$appearanceDuringStream teamRecomps=$teamDuringStream " +
                    "usageRecomps=$usageDuringStream dockRecomps=$dockDuringStream"
            )
            assertTrue(
                "A-1: chats[key] mutated $mutationsDuringStream times during $deltaCount deltas (expected <= 5)",
                mutationsDuringStream <= 5,
            )
            assertTrue(
                "A-1: root wrappers recomposed too often during streaming " +
                    "(appearance=$appearanceDuringStream, team=$teamDuringStream, usage=$usageDuringStream, dock=$dockDuringStream)",
                appearanceDuringStream <= 3 && teamDuringStream <= 3 && usageDuringStream <= 3 && dockDuringStream <= 3,
            )
        } finally {
            observer.dispose()
        }
    }

    // =========================================================================
    // A-1 + A-14: Conversation stable row keys preserve item state on loadOlder
    // =========================================================================
    @Test
    fun a1_a14_conversationPrependPreservesExistingRowState() {
        val harness = HermesHarness(botsPayload = ::defaultBots, sessionsPayload = ::defaultSessions)
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store, prefs = obj("keepSteps" to true, "toolStyle" to "bubbles", "reasoning" to true))
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 2 }
        val ref = ThreadRef("default", "studio-1", "Studio")
        model.open(ref)
        awaitMain { model.chats[ref.key]?.runtime == "rt-studio-1" }

        val initialRows = listOf(
            Bubble("u-1", "user", "Check the plan", 1000L),
            Bubble("r-1", "reasoning", "Unique reasoning detail alpha", 1010L, label = "Thinking"),
            Bubble("a-1", "assistant", "Plan looks good.", 1020L),
        )
        val snap = requireNotNull(model.chats[ref.key]).copy(rows = initialRows, older = 10)
        model.chats[ref.key] = snap

        compose.setContent {
            WithArtwork {
                WithAppearance(model) {
                    Conversation(model, tablet = false, currentHold = { null }, holdMemo = {})
                }
            }
        }
        compose.waitForIdle()

        // Expand the reasoning bubble so its rememberSaveable `expanded` becomes true.
        compose.onNodeWithText("Thinking").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Unique reasoning detail alpha").assertIsDisplayed()

        // Prepend 5 older messages (exact operation done by loadOlder()).
        val olderRows = (1..5).map { i -> Bubble("old-$i", "user", "Earlier message $i", 100L * i) }
        model.chats[ref.key] = snap.copy(rows = olderRows + snap.rows, older = null)
        compose.waitForIdle()

        val stillExpanded = runCatching {
            compose.onNodeWithText("Unique reasoning detail alpha").assertIsDisplayed()
            true
        }.getOrDefault(false)
        println("METRIC A-1/A-14-keys: expandedRowPreservedAfterPrepend=$stillExpanded")
        assertTrue(
            "A-1/A-14: Prepending older rows shifted Conversation item keys and destroyed expanded row state",
            stillExpanded,
        )
    }

    // =========================================================================
    // A-2a: refreshRoster() cancellation/restart livelock under event bursts
    // =========================================================================
    @Test
    fun a2_refreshRosterCompletesUnderEventBurstWithoutLivelock() {
        val initialConnected = AtomicInteger(0)
        val completedSessions = AtomicInteger(0)
        val harness = HermesHarness(
            botsPayload = ::defaultBots,
            sessionsPayload = ::defaultSessions,
            onHttp = { req ->
                if (req.path.orEmpty().startsWith("/hq/api/profiles/sessions/sidebar") && initialConnected.get() > 0) {
                    Thread.sleep(300)
                    completedSessions.incrementAndGet()
                    MockResponse().setHeader("Content-Type", "application/json")
                        .setBody(obj("recents" to obj("sessions" to defaultSessions())).toString())
                } else null
            },
        )
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 2 }
        initialConnected.set(1)
        val ws = requireNotNull(harness.wsByProfile["default"])

        // Emit 8 session.changed events 250ms apart (faster than 450ms debounce + 300ms fetch).
        for (i in 1..8) {
            ws.send(
                obj(
                    "method" to "event",
                    "params" to obj("type" to "session.changed", "session_id" to "other-chat", "payload" to obj()),
                ).toString()
            )
            pumpMain(250)
        }
        val completionsDuringBurst = completedSessions.get()
        println("METRIC A-2a: rosterCompletionsDuring2sBurst=$completionsDuringBurst")
        assertTrue(
            "A-2a: refreshRoster() livelocked under event burst (completions=$completionsDuringBurst, expected >= 2)",
            completionsDuringBurst >= 2,
        )
    }

    // =========================================================================
    // A-2b: Unconditional avatar re-download storm on unchanged roster refresh
    // =========================================================================
    @Test
    fun a2_applyRosterSkipsRedownloadingUnchangedAvatars() {
        val botsWithAvatars = {
            JSONArray()
                .put(obj("name" to "default", "display_name" to "Otto", "is_default" to true,
                    "has_avatar" to true, "ui_meta_revisions" to obj("hermes-bots" to 1, "dispatch-head" to 1)))
                .put(obj("name" to "ivy", "display_name" to "Ivy",
                    "has_avatar" to true, "ui_meta_revisions" to obj("hermes-bots" to 1, "dispatch-head" to 1)))
                .put(obj("name" to "otto", "display_name" to "Maple",
                    "has_avatar" to true, "ui_meta_revisions" to obj("hermes-bots" to 1, "dispatch-head" to 1)))
        }
        val avatarFetches = AtomicInteger(0)
        val harness = HermesHarness(
            botsPayload = botsWithAvatars,
            sessionsPayload = ::defaultSessions,
            onRpc = { method, params, _, _ ->
                if (method == "profiles.get_asset") {
                    avatarFetches.incrementAndGet()
                    obj("name" to params.text("name"), "found" to true, "data" to samplePhoto)
                } else null
            },
        )
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        awaitMain(message = {
            "online=${model.online} link=${model.link} bots=${model.bots.map { "${it.key}(has=${it.hasAvatar},photo=${it.photo.length})" }} fetches=${avatarFetches.get()}"
        }) { model.online && model.bots.size == 3 && model.bots.all { it.photo.isNotEmpty() } }
        val initialFetches = avatarFetches.get()
        assertEquals("Initial load should fetch 3 avatars once", 3, initialFetches)

        val ws = requireNotNull(harness.wsByProfile["default"])
        // Trigger 2 roster refreshes with unchanged revisions.
        repeat(2) {
            val beforeSessions = harness.sessionsCalls.get()
            ws.send(
                obj(
                    "method" to "event",
                    "params" to obj("type" to "session.changed", "session_id" to "unrelated", "payload" to obj()),
                ).toString()
            )
            awaitMain { harness.sessionsCalls.get() > beforeSessions }
            pumpMain(150)
        }
        val totalFetches = avatarFetches.get()
        println("METRIC A-2b: initialAvatarFetches=$initialFetches totalAfter2UnchangedRefreshes=$totalFetches")
        assertEquals(
            "A-2b: Unchanged avatars were re-downloaded on roster refresh (total=$totalFetches, expected 3)",
            3,
            totalFetches,
        )
    }

    // =========================================================================
    // A-3: Cookie-auth GatewayHttp must not serialize concurrent HTTP I/O
    // =========================================================================
    @Test
    fun a3_cookieAuthHttpAllowsConcurrentRequestsDuringSlowDownload() = runBlocking {
        val slowStarted = CountDownLatch(1)
        val releaseSlow = CountDownLatch(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                return if (path.startsWith("/hq/api/file")) {
                    slowStarted.countDown()
                    releaseSlow.await(5, TimeUnit.SECONDS)
                    MockResponse().setBody("slow-file-body")
                } else {
                    jsonReply("""{"ok":true}""")
                }
            }
        }
        val http = GatewayHttp(base, cookieCredentials, client) {}
        val slowDownload = async(Dispatchers.IO) { http.download("/api/file", "ivy") }
        assertTrue("Slow download did not reach server", slowStarted.await(3, TimeUnit.SECONDS))

        val startMs = System.nanoTime()
        val fastResult = withTimeoutOrNull(700) {
            withContext(Dispatchers.IO) { http.request("/api/status") }
        }
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startMs)
        releaseSlow.countDown()
        slowDownload.await()

        println("METRIC A-3: fastStatusDuringSlowCookieDownload=${fastResult != null} elapsedMs=$elapsedMs")
        assertNotNull(
            "A-3: /api/status was HoL-blocked behind slow cookie-auth download for >700ms",
            fastResult,
        )
        assertTrue(fastResult!!.optBoolean("ok"))
    }

    // =========================================================================
    // A-4a: GatewayHttp decodes large JSON responses off caller thread
    // =========================================================================
    @Test
    fun a4a_gatewayHttpDecodesLargeJsonOffCallerThread() = runBlocking {
        val sb = StringBuilder(10_500_000)
        sb.append("{\"items\":[")
        for (i in 0 until 95_000) {
            if (i > 0) sb.append(',')
            sb.append("{\"id\":\"").append(i).append("\",\"title\":\"Studio item number ").append(i)
                .append("\",\"preview\":\"Fictional body text for benchmark entry ").append(i).append("\"}")
        }
        sb.append("]}")
        val largeJson = sb.toString()

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = jsonReply(largeJson)
        }
        val http = GatewayHttp(base, bearerCredentials, client) {}
        val singleThread = Executors.newSingleThreadExecutor { r -> Thread(r, "MainSimThread") }
        val baseDispatcher = singleThread.asCoroutineDispatcher()
        val maxDispatchBlockMs = java.util.concurrent.atomic.AtomicLong(0L)
        val callerDispatches = AtomicInteger(0)
        val mainSim = object : kotlinx.coroutines.CoroutineDispatcher() {
            override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) {
                baseDispatcher.dispatch(context) {
                    callerDispatches.incrementAndGet()
                    val started = System.nanoTime()
                    try {
                        block.run()
                    } finally {
                        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
                        maxDispatchBlockMs.accumulateAndGet(elapsedMs, ::maxOf)
                    }
                }
            }
        }
        try {
            val count = withContext(mainSim) {
                http.request("/api/big").getJSONArray("items").length()
            }
            assertEquals(95_000, count)
            val stall = maxDispatchBlockMs.get()
            val hops = callerDispatches.get()
            println("METRIC A-4a: callerThreadMaxStallMsForLargeJson=$stall callerDispatches=$hops payloadBytes=${largeJson.length}")
            assertTrue(
                "A-4a: GatewayHttp stalled caller thread for ${stall}ms parsing ${largeJson.length}B JSON (expected < 15ms)",
                stall < 15L,
            )
            assertTrue(
                "A-4a: GatewayHttp did not hop off caller thread to decode JSON (callerDispatches=$hops, expected >= 3)",
                hops >= 3,
            )
        } finally {
            baseDispatcher.close()
            singleThread.shutdownNow()
        }
    }

    // =========================================================================
    // A-4b: HermesSocket.gatewayFrame avoids JSONObject(toString()) on deltas
    // =========================================================================
    @Test
    fun a4b_gatewayFrameDoesNotCallToStringCopyObjectOnDeltas() {
        val toStringCalls = AtomicInteger(0)
        val payload = object : JSONObject() {
            override fun toString(): String {
                toStringCalls.incrementAndGet()
                return super.toString()
            }
            override fun toString(indentFactor: Int): String {
                toStringCalls.incrementAndGet()
                return super.toString(indentFactor)
            }
        }
        payload.put("text", "Hello world")
        val params = obj(
            "type" to "message.delta",
            "session_id" to "rt-1",
            "seq" to 1,
            "run_id" to "run-1",
            "execution_generation" to 2,
            "payload" to payload,
        )
        repeat(100) {
            val ev = requireNotNull(gatewayFrame(params))
            assertEquals("Hello world", ev.payload.text("text"))
            assertEquals("run-1", ev.payload.text("run_id"))
        }
        assertFalse("Original payload must not be mutated", payload.has("run_id"))
        println("METRIC A-4b: gatewayFrameToStringCallsFor100Deltas=${toStringCalls.get()}")
        assertEquals(
            "A-4b: gatewayFrame called toString()/copyObject() ${toStringCalls.get()} times on 100 deltas",
            0,
            toStringCalls.get(),
        )
    }

    // =========================================================================
    // A-4c: Chat deletion batches prefs mutations instead of 7-10 separate writes
    // =========================================================================
    @Test
    fun a4c_chatDeletionBatchesPrefsWrites() {
        val targetThread = ThreadRef("default", "del-1", "Disposable chat", updated = 2000L)
        val sessionsWithTarget = {
            JSONArray()
                .put(obj("id" to "del-1", "profile" to "default", "title" to "Disposable chat", "last_active" to 2000))
        }
        val harness = HermesHarness(
            botsPayload = ::defaultBots,
            sessionsPayload = sessionsWithTarget,
            onHttp = { req ->
                val path = req.path.orEmpty()
                when {
                    path.contains("/mutation-snapshot") ->
                        jsonReply("""{"exists":true,"profile":"default","stored_session_id":"del-1","runtime_revision":1}""")
                    req.method == "DELETE" && path.contains("/api/sessions/del-1") ->
                        jsonReply("""{"ok":true,"deleted":true,"session_id":"del-1","profile":"default"}""")
                    else -> null
                }
            },
        )
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        val key = targetThread.key
        val initialPrefs = obj(
            THREAD_BACKGROUNDS to obj(key to obj("source" to "glow", "wash" to 30)),
            "botChatShortcuts" to JSONArray().put(key),
            OFFLINE_FLAGS to obj(
                "pin/$key" to obj("token" to "t1", "flag" to "pin", "value" to true, "activity" to 2000L),
                "unread/$key" to obj("token" to "t2", "flag" to "unread", "value" to false, "activity" to 2000L),
            ),
            "read" to obj(key to 2000L),
            "chatPins" to obj(key to true),
            "chatModels" to obj(key to obj("model" to "fictional-1", "provider" to "demo")),
            "browserWorkspaces" to obj(key to obj("tabs" to JSONArray())),
            "botThreads" to JSONArray().put(SideThread("child-1", "default", ThreadAnchor("del-1", "b1", 1), 1000L).json(true)),
        )
        seedHermesStore(store, prefs = initialPrefs)
        val model = startModel(store)

        awaitMain { model.online && model.threads.any { it.key == key } }
        drainStoreDispatcher()
        store.resetCounts()

        val liveThread = model.threads.first { it.key == key }
        model.deleteAfterUndo(liveThread)
        awaitMain { model.sessionUndo != null }
        val undo = requireNotNull(model.sessionUndo)
        // Reset counts right before the commit+cleanup executes
        drainStoreDispatcher()
        store.resetCounts()

        model.finishUndo(undo, undoPressed = false)
        awaitMain { model.threads.none { it.key == key } }
        drainStoreDispatcher()

        val prefsWrites = store.countOf("acct-studio/prefs")
        println("METRIC A-4c: prefsWritesOnSingleChatDelete=$prefsWrites allWrites=${store.writes}")
        assertTrue(
            "A-4c: Single chat delete performed $prefsWrites separate prefs writes (expected <= 2)",
            prefsWrites <= 2,
        )
    }

    // =========================================================================
    // A-5a: PreferenceSync calls profiles.list ONCE per sync pass (not 5x)
    // =========================================================================
    @Test
    fun a5a_preferenceSyncCallsProfilesListOnceForFiveSharedDocs() = runBlocking {
        val workspace = SampleWorkspace()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val raw = DemoGateway("default", workspace, scope) {}
            val profilesListCalls = AtomicInteger(0)
            val api = object : HqApi by raw {
                override val demo = false
                override suspend fun rpc(method: String, params: JSONObject): JSONObject {
                    if (method == "profiles.list") profilesListCalls.incrementAndGet()
                    return raw.rpc(method, params)
                }
            }
            var prefs = obj(
                "synced" to JSONArray(listOf("settings", "hidden", "bots", "sessions", "library")),
                "theme" to "dark",
                "botPins" to JSONArray(listOf("ivy")),
                "snippets" to JSONArray().put(obj("id" to "s1", "title" to "Note", "text" to "Hello")),
            )
            val sync = PreferenceSync(scope, { api }, { true }, { prefs }) { prefs = it }
            sync.schedule(immediate = true)
            val deadline = System.currentTimeMillis() + 5_000
            while (sync.busy && System.currentTimeMillis() < deadline) delay(10)
            assertEquals("Up to date", sync.status)
            println("METRIC A-5a: preferenceSyncProfilesListCallsFor5Docs=${profilesListCalls.get()}")
            assertEquals(
                "A-5a: PreferenceSync called profiles.list ${profilesListCalls.get()} times for 5 docs (expected 1)",
                1,
                profilesListCalls.get(),
            )
        } finally {
            scope.cancel()
        }
    }

    // =========================================================================
    // A-5b: Startup triplicate PlanRepository.fetch(), tasks.changed livelock,
    //       and Bot switch workspace-wide re-fetch
    // =========================================================================
    @Test
    fun a5b_startupTasksDeduplicatedNoLivelockAndBotSwitchNoWorkspaceRefetch() {
        val taskDelayMs = AtomicInteger(0)
        val harness = HermesHarness(
            botsPayload = ::defaultBots,
            sessionsPayload = ::defaultSessions,
            onHttp = { req ->
                val path = req.path.orEmpty()
                if (path.startsWith("/hq/api/plugins/hermes-hq-push/tasks") && !path.contains("/settings")) {
                    val d = taskDelayMs.get()
                    if (d > 0) Thread.sleep(d.toLong())
                    null // fall through to count + reply
                } else null
            },
        )
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        val tasksWidgetChoice = WidgetChoice(WidgetKind.Tasks, "today")
        val prefs = obj(
            "notifications" to true,
            "notify-task" to true,
            "showTasks" to true,
            GATEWAY_TASKS to true,
            "pins" to JSONArray(listOf("bots", "jobs", "more")),
            WidgetKind.Tasks.pref to tasksWidgetChoice.json(),
        )
        seedHermesStore(store, prefs = prefs)
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 2 }
        model.selectTab("more")
        val ws = requireNotNull(harness.wsByProfile["default"])

        // Mount the workspace-wide composables that run on sign-in.
        taskDelayMs.set(150)
        compose.setContent {
            SystemEntry(model)
            ObserveTaskChats(model)
            rememberJobBadge(model)
            DiscoverPlugins(model)
        }
        compose.mainClock.advanceTimeBy(2_000)
        pumpMain(1_500)
        compose.waitForIdle()

        val startupTaskCalls = harness.tasksCalls.get()
        assertTrue("Expected startup /tasks fetch to run (got $startupTaskCalls)", startupTaskCalls >= 1)

        // Emit 4 rapid tasks.changed events while /tasks takes 250ms.
        taskDelayMs.set(250)
        val beforeBurstTasks = harness.tasksCalls.get()
        for (i in 1..4) {
            ws.send(
                obj(
                    "method" to "event",
                    "params" to obj("type" to "tasks.changed", "session_id" to "", "payload" to obj()),
                ).toString()
            )
            pumpMain(80)
            compose.mainClock.advanceTimeBy(80)
        }
        compose.mainClock.advanceTimeBy(1_500)
        pumpMain(1_200)
        val burstTaskCalls = harness.tasksCalls.get() - beforeBurstTasks

        // Switch active Bot from default -> ivy and verify workspace-wide effects do NOT refetch.
        taskDelayMs.set(0)
        val tasksBeforeSwitch = harness.tasksCalls.get()
        val jobsBeforeSwitch = harness.jobsCalls.get()
        val pluginsBeforeSwitch = harness.pluginsCalls.get()

        val ivy = model.bots.first { it.key == "ivy" }
        model.openBot(ivy)
        awaitMain { model.api?.profile == "ivy" }
        compose.mainClock.advanceTimeBy(1_500)
        pumpMain(800)

        val extraTasksOnSwitch = harness.tasksCalls.get() - tasksBeforeSwitch
        val extraJobsOnSwitch = harness.jobsCalls.get() - jobsBeforeSwitch
        val extraPluginsOnSwitch = harness.pluginsCalls.get() - pluginsBeforeSwitch

        println(
            "METRIC A-5b: startupTaskCalls=$startupTaskCalls burstTaskCalls=$burstTaskCalls " +
                "botSwitchExtra(tasks=$extraTasksOnSwitch,jobs=$extraJobsOnSwitch,plugins=$extraPluginsOnSwitch)"
        )
        assertTrue(
            "A-5b: Startup fired $startupTaskCalls concurrent /tasks fetches (expected 1)",
            startupTaskCalls <= 1,
        )
        assertTrue(
            "A-5b: 4 rapid tasks.changed events fired $burstTaskCalls /tasks fetches (expected <= 2)",
            burstTaskCalls <= 2,
        )
        assertEquals(
            "A-5b: Switching active Bot re-fetched workspace-wide endpoints (tasks=$extraTasksOnSwitch, jobs=$extraJobsOnSwitch, plugins=$extraPluginsOnSwitch)",
            0,
            extraTasksOnSwitch + extraJobsOnSwitch + extraPluginsOnSwitch,
        )
    }

    // =========================================================================
    // A-8: Background pauses roster traffic & closes primary sockets after grace
    // =========================================================================
    @Test
    fun a8_backgroundPausesRosterTrafficAndClosesPrimarySocketsAfterGrace() {
        val harness = HermesHarness(botsPayload = ::defaultBots, sessionsPayload = ::defaultSessions)
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        // Speed up background grace timer when implemented (no-op on unmodified main).
        runCatching {
            val field = model.javaClass.getDeclaredField("backgroundGraceMs")
            field.isAccessible = true
            field.setLong(model, 350L)
        }

        awaitMain { model.online && model.bots.size == 2 && harness.openSockets.get() >= 1 }
        drainStoreDispatcher()

        val ws = requireNotNull(harness.wsByProfile["default"])
        val sessionsBeforeBg = harness.sessionsCalls.get()
        store.resetCounts()

        // Background the app.
        model.foreground(false)

        // Emit session.changed immediately while backgrounded.
        ws.send(
            obj(
                "method" to "event",
                "params" to obj("type" to "session.changed", "session_id" to "bg-chat", "payload" to obj()),
            ).toString()
        )
        pumpMain(900)
        drainStoreDispatcher()

        val sessionsWhileBg = harness.sessionsCalls.get() - sessionsBeforeBg
        val rosterWritesWhileBg = store.countOf("acct-studio/roster")
        val closedAfterGrace = harness.closedSockets.get()

        println(
            "METRIC A-8: sessionsWhileBg=$sessionsWhileBg rosterWritesWhileBg=$rosterWritesWhileBg " +
                "primarySocketsClosedAfterGrace=$closedAfterGrace"
        )
        assertEquals("A-8: refreshRoster() ran while backgrounded ($sessionsWhileBg fetches)", 0, sessionsWhileBg)
        assertEquals("A-8: saveRoster() wrote Vault while backgrounded ($rosterWritesWhileBg writes)", 0, rosterWritesWhileBg)
        assertTrue(
            "A-8: Primary WebSocket stayed open after background grace period (closed=$closedAfterGrace)",
            closedAfterGrace >= 1,
        )

        // Returning to foreground should reconnect cleanly and catch up.
        val openBeforeReturn = harness.openSockets.get()
        model.foreground(true)
        awaitMain { harness.openSockets.get() > openBeforeReturn && model.online }
    }

    // =========================================================================
    // A-13a: OpenClaw ClawClient saveChecked must not block OkHttp WS reader thread
    // =========================================================================
    @Test
    fun a13a_clawClientSaveCheckedRunsOffOkHttpReaderThread() = runBlocking {
        val saveThreadName = AtomicReference<String>("")
        ClawFixture().use { fixture ->
            val client = ClawClient(
                base = "wss://studio.example/team/gateway",
                credentials = obj("token" to "fictional-token"),
                save = {},
                onEvent = { _, _ -> },
                onDisconnect = {},
                factory = fixture.factory,
                timeoutMs = 5_000L,
                saveChecked = { _, commit ->
                    saveThreadName.set(Thread.currentThread().name)
                    commit()
                },
                onDisconnectError = null,
            )
            try {
                fixture.enqueue()
                val connecting = async { client.connect() }
                fixture.next("connect").ok(hello())
                withTimeout(5_000) { connecting.await() }
            } finally {
                client.close()
            }
        }
        val thread = saveThreadName.get()
        println("METRIC A-13a: clawSaveCheckedThread='$thread'")
        assertFalse(
            "A-13a: ClawClient ran saveChecked synchronously on OkHttp WS reader thread ('$thread')",
            thread.contains("OkHttp", ignoreCase = true),
        )
    }

    // =========================================================================
    // A-13b: HqModel OpenClaw handshake must not stall behind busy storeDispatcher
    // =========================================================================
    @Test
    fun a13b_clawHandshakeNotBlockedByBusyStoreDispatcher() = runBlocking {
        ClawFixture().use { fixture ->
            val store = CountingStore()
            val accountKey = "acct-claw"
            val account = Account(accountKey, "Claw", "wss://studio.example/team/gateway", Engine.OPENCLAW)
            store.data["directory"] = obj("current" to accountKey, "accounts" to JSONArray().put(account.json()))
            store.data["$accountKey/login"] = obj("token" to "fictional-token")
            store.data["$accountKey/prefs"] = obj()

            fixture.enqueue()
            val model = startModel(store, clawFactory = fixture.factory)
            val connectReq = withTimeout(5_000) {
                var req: ClawFixture.Call? = null
                while (req == null) {
                    Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
                    req = withTimeoutOrNull(40) { fixture.next("connect") }
                }
                req
            }

            // Now hold storeDispatcher busy (simulating 25 MB attachment chunk staging).
            val holdStarted = CountDownLatch(1)
            val holdRelease = CountDownLatch(1)
            val hold = launch(storeDispatcher) {
                holdStarted.countDown()
                holdRelease.await(4, TimeUnit.SECONDS)
            }
            try {
                assertTrue(holdStarted.await(2, TimeUnit.SECONDS))
                val saveStart = System.nanoTime()
                connectReq.ok(hello("dt-rotated"))
                val agentsReq = withTimeoutOrNull(800) {
                    var req: ClawFixture.Call? = null
                    while (req == null) {
                        Shadows.shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
                        req = withTimeoutOrNull(40) { fixture.next("agents.list") }
                    }
                    req
                }
                val handshakeMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - saveStart)
                println("METRIC A-13b: clawHandshakeCompletedWhileStoreBusy=${agentsReq != null} elapsedMs=$handshakeMs")
                assertNotNull(
                    "A-13b: OpenClaw handshake stalled behind busy storeDispatcher (>800ms)",
                    agentsReq,
                )
            } finally {
                holdRelease.countDown()
                hold.join()
                closeModel(model)
            }
        }
    }

    // =========================================================================
    // A-14: BotPreviews update for Bot B must NOT cancel Bot A's in-flight read
    // =========================================================================
    @Test
    fun a14_botPreviewsUpdateForBotBDoesNotCancelBotARead() {
        val ivyStarted = CountDownLatch(1)
        val releaseIvy = CountDownLatch(1)
        val ivyRequests = AtomicInteger(0)
        val ottoMarkCount = AtomicInteger(1)

        val botsDynamic = {
            JSONArray()
                .put(
                    obj(
                        "name" to "default", "display_name" to "Default", "is_default" to true,
                        "canonical_session" to obj("id" to "s-def", "profile" to "default", "hidden" to true),
                    )
                )
                .put(
                    obj(
                        "name" to "ivy", "display_name" to "Ivy",
                        "canonical_session" to obj(
                            "id" to "s-ivy", "profile" to "ivy", "hidden" to true,
                            "preview" to "Hi", "message_count" to 2, "last_active" to 1000,
                        ),
                    )
                )
                .put(
                    obj(
                        "name" to "otto", "display_name" to "Otto",
                        "canonical_session" to obj(
                            "id" to "s-otto", "profile" to "otto", "hidden" to true,
                            "preview" to "Msg ${ottoMarkCount.get()}",
                            "message_count" to ottoMarkCount.get(),
                            "last_active" to (1000 + ottoMarkCount.get()),
                        ),
                    )
                )
        }
        val harness = HermesHarness(
            botsPayload = botsDynamic,
            sessionsPayload = ::defaultSessions,
            onHttp = { req ->
                val path = req.path.orEmpty()
                when {
                    path.contains("/api/sessions/s-ivy/messages") -> {
                        ivyRequests.incrementAndGet()
                        ivyStarted.countDown()
                        releaseIvy.await(4, TimeUnit.SECONDS)
                        jsonReply(
                            obj(
                                "messages" to JSONArray()
                                    .put(obj("row_id" to 1, "timestamp" to 1001, "role" to "user", "content" to "Hi"))
                                    .put(obj("row_id" to 2, "timestamp" to 1002, "role" to "assistant", "content" to "Ivy reply"))
                            ).toString()
                        )
                    }
                    path.contains("/api/sessions/s-otto/messages") -> {
                        jsonReply(
                            obj(
                                "messages" to JSONArray()
                                    .put(obj("row_id" to 1, "timestamp" to 1001, "role" to "user", "content" to "Hi"))
                                    .put(obj("row_id" to 2, "timestamp" to 1002, "role" to "assistant", "content" to "Otto reply"))
                            ).toString()
                        )
                    }
                    else -> null
                }
            },
        )
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 3 }

        compose.setContent {
            WithArtwork {
                WithAppearance(model) {
                    BotsPage(model)
                }
            }
        }
        assertTrue("Ivy preview request did not start", ivyStarted.await(5, TimeUnit.SECONDS))

        // While Ivy's preview HTTP read is in flight, update Otto's mark via roster refresh!
        ottoMarkCount.set(2)
        val ws = requireNotNull(harness.wsByProfile["default"])
        ws.send(
            obj(
                "method" to "event",
                "params" to obj("type" to "profiles.changed", "session_id" to "", "payload" to obj()),
            ).toString()
        )
        // Wait until roster refresh updates Otto's primaryMark AND Compose recomposes BotsPage while Ivy is STILL in flight!
        awaitMain { model.bots.firstOrNull { it.key == "otto" }?.primaryMark?.messages == 2L }
        compose.mainClock.advanceTimeBy(100)
        compose.waitForIdle()
        pumpMain(300)
        releaseIvy.countDown()
        pumpMain(400)
        compose.waitForIdle()

        println("METRIC A-14-previews: ivyPreviewRequests=${ivyRequests.get()}")
        assertEquals(
            "A-14: Updating Otto's mark cancelled & restarted Ivy's in-flight preview read (ivyRequests=${ivyRequests.get()}, expected 1)",
            1,
            ivyRequests.get(),
        )
    }

    // =========================================================================
    // A-1 correctness: immediate flush on tool.start / message.complete (no text)
    //                  + run_id latching + readTail(confirmedIdle=true) preserves buffer
    // =========================================================================
    @Test
    fun a1_streamCoalesceFlushesOnToolCompleteAndConfirmedIdle() {
        val harness = HermesHarness(botsPayload = ::defaultBots, sessionsPayload = ::defaultSessions)
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        awaitMain { model.online && model.bots.size == 2 && model.threads.isNotEmpty() }
        val target = ThreadRef("default", "studio-1", "Studio")
        model.open(target)
        awaitMain { model.chat?.runtime == "rt-studio-1" }
        val ws = requireNotNull(harness.wsByProfile["default"])

        // Turn 1: delta #1 omits run_id, delta #2 supplies run_id (must latch!), coalesced deltas,
        // tool.start -> tool.complete, more deltas, then message.complete WITHOUT text field.
        fun sendEvent(type: String, payload: JSONObject, seq: Long) {
            ws.send(
                obj(
                    "method" to "event",
                    "params" to obj(
                        "type" to type,
                        "session_id" to "rt-studio-1",
                        "seq" to seq,
                        "payload" to payload,
                    ),
                ).toString()
            )
        }
        sendEvent("message.delta", obj("delta" to "Alpha "), 1)
        sendEvent("message.delta", obj("delta" to "Beta ", "run_id" to "run-1", "segment" to 0), 2)
        sendEvent("message.delta", obj("delta" to "Gamma", "run_id" to "run-1", "segment" to 0), 3)
        sendEvent("tool.start", obj("tool_call_id" to "t1", "tool_name" to "search", "arguments" to obj("q" to "test")), 4)
        sendEvent("tool.complete", obj("tool_call_id" to "t1", "tool_name" to "search", "result" to "ok"), 5)
        sendEvent("message.delta", obj("delta" to "Final ", "run_id" to "run-1", "segment" to 1), 6)
        sendEvent("message.delta", obj("delta" to "answer!", "run_id" to "run-1", "segment" to 1), 7)
        sendEvent("message.complete", obj("run_id" to "run-1"), 8)

        awaitMain {
            val c = model.chat
            c != null && !c.running && c.rows.any { it.role == "tool" && !it.partial }
        }
        val rowsAfterComplete = requireNotNull(model.chat).rows
        val toolIdx = rowsAfterComplete.indexOfFirst { it.role == "tool" && it.key == "t1" }
        assertTrue("Expected tool row t1 in transcript", toolIdx >= 0)
        val beforeTool = rowsAfterComplete.subList(0, toolIdx).filter { it.role == "assistant" }.joinToString("") { it.text }
        val afterTool = rowsAfterComplete.subList(toolIdx + 1, rowsAfterComplete.size)
            .filter { it.role == "assistant" }.joinToString("") { it.text }
        assertTrue("First assistant segment before tool lost coalesced text: '$beforeTool'", beforeTool.contains("Alpha Beta Gamma"))
        assertEquals("Final assistant segment after tool must preserve coalesced tail without text in message.complete", "Final answer!", afterTool)

        // Turn 2: stream deltas without message.complete, then readTail(confirmedIdle = true)
        // when server has no newer stored message must flush buffered deltas instead of dropping them.
        sendEvent("message.delta", obj("delta" to "One ", "run_id" to "run-2"), 9)
        awaitMain { model.chat?.running == true && model.chat?.stream?.run == "run-2" }
        for (i in 2..6) {
            sendEvent("message.delta", obj("delta" to "part$i ", "run_id" to "run-2"), 8L + i)
        }
        pumpMain(10) // Keep deltas buffered before flush timer fires (40ms)
        val snapBeforeQuiet = requireNotNull(model.chat)
        val tailScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            tailScope.launch { model.readTail(snapBeforeQuiet, confirmedIdle = true) }
            awaitMain { model.chat?.running == false }
        } finally {
            tailScope.cancel()
        }
        val settled = requireNotNull(model.chat)
        assertFalse("confirmedIdle readTail should settle running=false", settled.running)
        val tailText = settled.rows.lastOrNull { it.role == "assistant" }?.text.orEmpty()
        println("METRIC A-1-correctness: beforeTool='$beforeTool' afterTool='$afterTool' quietTail='$tailText'")
        assertEquals("One part2 part3 part4 part5 part6 ", tailText)
    }

    // =========================================================================
    // A-3 correctness: Set-Cookie rollback guard + retry-once only on safe GET (never POST)
    // =========================================================================
    @Test
    fun a3_cookieRotationGuardsRollbackAndRetriesOnlySafeRequests() = runBlocking {
        val slowEntered = CountDownLatch(1)
        val releaseSlow = CountDownLatch(1)
        val retryGetEntered = CountDownLatch(1)
        val retryPostEntered = CountDownLatch(1)
        val releaseStale401 = CountDownLatch(1)
        val getAttempts = AtomicInteger(0)
        val postAttempts = AtomicInteger(0)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path.orEmpty()
                val cookie = request.getHeader("Cookie").orEmpty()
                return when {
                    path.endsWith("/api/slow-old-cookie") -> {
                        slowEntered.countDown()
                        releaseSlow.await(4, TimeUnit.SECONDS)
                        MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "application/json")
                            .addHeader("Set-Cookie", "hermes_session_at=stale_c1; Path=/; HttpOnly")
                            .setBody("""{"ok":true}""")
                    }
                    path.endsWith("/api/fast-new-cookie") -> {
                        MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "application/json")
                            .addHeader("Set-Cookie", "hermes_session_at=fresh_c2; Path=/; HttpOnly")
                            .setBody("""{"ok":true}""")
                    }
                    path.endsWith("/api/safe-retry-get") -> {
                        val attempt = getAttempts.incrementAndGet()
                        if (cookie.contains("hermes_session_at=fresh_c2")) {
                            retryGetEntered.countDown()
                            releaseStale401.await(4, TimeUnit.SECONDS)
                            MockResponse().setResponseCode(401).setBody("""{"error":"stale"}""")
                        } else if (cookie.contains("hermes_session_at=rotated_c3")) {
                            MockResponse().setResponseCode(200).addHeader("Content-Type", "application/json")
                                .setBody("""{"ok":true,"attempt":$attempt}""")
                        } else {
                            MockResponse().setResponseCode(401)
                        }
                    }
                    path.endsWith("/api/unsafe-post") -> {
                        postAttempts.incrementAndGet()
                        retryPostEntered.countDown()
                        releaseStale401.await(4, TimeUnit.SECONDS)
                        MockResponse().setResponseCode(401).setBody("""{"error":"stale"}""")
                    }
                    path.endsWith("/api/rotate-to-c3") -> {
                        MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "application/json")
                            .addHeader("Set-Cookie", "hermes_session_at=rotated_c3; Path=/; HttpOnly")
                            .setBody("""{"ok":true}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }

        val rotatedHistory = CopyOnWriteArrayList<String>()
        val http = GatewayHttp(
            base = base,
            credentials = obj("cookies" to obj("hermes_session_at" to "init_c0")),
            onRotate = { rotatedHistory.add(it.child("cookies").text("hermes_session_at")) },
            client = client,
        )

        // 1. Slow request (gen 0) must NOT roll back newer Set-Cookie (gen 1 = fresh_c2).
        val slow = async(Dispatchers.IO) { http.request("/api/slow-old-cookie") }
        assertTrue(slowEntered.await(3, TimeUnit.SECONDS))
        http.request("/api/fast-new-cookie")
        assertEquals("fresh_c2", http.current().child("cookies").text("hermes_session_at"))
        releaseSlow.countDown()
        slow.await()
        assertEquals(
            "A-3: Slow older-gen Set-Cookie rolled back newer cookie!",
            "fresh_c2",
            http.current().child("cookies").text("hermes_session_at"),
        )
        assertEquals(listOf("fresh_c2"), rotatedHistory.toList())

        // 2. Concurrent GET retries ONCE on 401 when cookieGen advanced; POST NEVER replays on 401.
        val safeGet = async(Dispatchers.IO) { http.request("/api/safe-retry-get", "GET") }
        val unsafePost = async(Dispatchers.IO) {
            runCatching { http.request("/api/unsafe-post", "POST", obj("action" to "mutate")) }
        }
        assertTrue(retryGetEntered.await(3, TimeUnit.SECONDS))
        assertTrue(retryPostEntered.await(3, TimeUnit.SECONDS))
        http.request("/api/rotate-to-c3")
        assertEquals("rotated_c3", http.current().child("cookies").text("hermes_session_at"))
        releaseStale401.countDown()

        val getResult = safeGet.await()
        val postResult = unsafePost.await()
        println(
            "METRIC A-3-correctness: cookieAfterSlow=${http.current().child("cookies").text("hermes_session_at")} " +
                "getAttempts=${getAttempts.get()} postAttempts=${postAttempts.get()} postFailed=${postResult.isFailure}"
        )
        assertTrue(getResult.optBoolean("ok"))
        assertEquals("Safe GET must retry exactly once after cookie rotation", 2, getAttempts.get())
        assertEquals("Non-GET POST must NEVER replay on 401", 1, postAttempts.get())
        assertTrue("Non-GET POST must surface 401 failure", postResult.isFailure)
    }

    // =========================================================================
    // A-4c correctness: CoalescedStoreWriter.drop() prevents out-of-order stale overwrite
    // =========================================================================
    @Test
    fun a4c_coalescedStoreWriterDropPreventsStaleOverwrite() = runBlocking {
        val single = Dispatchers.IO.limitedParallelism(1)
        val writerScope = CoroutineScope(SupervisorJob() + single)
        val store = CountingStore()
        val writer = CoalescedStoreWriter(writerScope, store)
        val gateStarted = CountDownLatch(1)
        val gateRelease = CountDownLatch(1)
        val gate = writerScope.launch {
            gateStarted.countDown()
            gateRelease.await(4, TimeUnit.SECONDS)
        }
        try {
            assertTrue(gateStarted.await(2, TimeUnit.SECONDS))
            val key = "acct-studio/prefs"
            // Queue C1 (v=1), then drop + queue direct C2 (v=2), then enqueue C3 (v=3).
            writer.enqueue(key) { obj("v" to 1) }
            writer.drop(key)
            val direct = writerScope.launch { store.saveChatRecord(key, obj("v" to 2)) }
            writer.enqueue(key) { obj("v" to 3) }

            gateRelease.countDown()
            gate.join()
            direct.join()
            // Drain single-threaded dispatcher completely.
            withContext(single) {}

            val finalV = store.read(key)?.optInt("v") ?: -1
            println("METRIC A-4c-ordering: finalV=$finalV writeCount=${store.countOf(key)}")
            assertEquals("CoalescedStoreWriter must preserve strict linear order v1(dropped)->v2->v3", 3, finalV)
            assertEquals("Dropped v1 must not write; only v2 and v3 should execute", 2, store.countOf(key))
        } finally {
            gateRelease.countDown()
            writerScope.cancel()
        }
    }

    // =========================================================================
    // A-8 correctness: Active foreground transfer / voice skips closing primary sockets
    // =========================================================================
    @Test
    fun a8_backgroundGraceSkipsClosingSocketsWhenActiveTransfer() {
        val harness = HermesHarness(botsPayload = ::defaultBots, sessionsPayload = ::defaultSessions)
        server.dispatcher = harness.dispatcher
        val store = CountingStore()
        seedHermesStore(store)
        val model = startModel(store)

        runCatching {
            val field = model.javaClass.getDeclaredField("backgroundGraceMs")
            field.isAccessible = true
            field.setLong(model, 250L)
        }

        awaitMain { model.online && model.bots.size == 2 && harness.openSockets.get() >= 1 }
        val prevActive = ReplyTransferStatus.active
        try {
            ReplyTransferStatus.active = ReplyProgress("live-1", 1, ReplyProgress.Phase.Receiving)
            assertTrue("needsBackgroundConnection should be true during active transfer", model.needsBackgroundConnection())

            model.foreground(false)
            pumpMain(700)

            val closedWhileActive = harness.closedSockets.get()
            println("METRIC A-8-active-guard: closedWhileActive=$closedWhileActive online=${model.online}")
            assertEquals("Primary sockets must NOT close while a live transfer/call is active", 0, closedWhileActive)
            assertTrue("Model should remain online while active transfer holds connection", model.online)
        } finally {
            ReplyTransferStatus.active = prevActive
        }
    }

    // =========================================================================
    // A-13 correctness: Strict FIFO event delivery while saveChecked is held off-reader
    // =========================================================================
    @Test
    fun a13_clawClientPreservesStrictFifoDuringSlowSaveChecked() = runBlocking {
        val saveStarted = CountDownLatch(1)
        val releaseSave = CountDownLatch(1)
        val received = CopyOnWriteArrayList<Int>()
        val disconnectErrors = CopyOnWriteArrayList<String>()

        ClawFixture().use { fixture ->
            val client = ClawClient(
                base = "wss://studio.example/team/gateway",
                credentials = obj("token" to "fictional-token"),
                save = {},
                onEvent = { name, payload ->
                    if (name == "tick") received.add(payload.optInt("n"))
                },
                onDisconnect = {},
                factory = fixture.factory,
                timeoutMs = 5_000L,
                saveChecked = { _, commit ->
                    saveStarted.countDown()
                    releaseSave.await(4, TimeUnit.SECONDS)
                    commit()
                },
                onDisconnectError = { disconnectErrors.add(it.code) },
            )
            try {
                fixture.enqueue()
                val connecting = async { client.connect() }
                val connectCall = fixture.next("connect")
                connectCall.ok(hello("dt-fifo"))

                assertTrue("saveChecked did not start", saveStarted.await(3, TimeUnit.SECONDS))
                // Send 3 sequenced frames while saveChecked is blocked off OkHttp reader thread.
                connectCall.event("tick", obj("n" to 1), seq = 1)
                connectCall.event("tick", obj("n" to 2), seq = 2)
                connectCall.event("tick", obj("n" to 3), seq = 3)
                delay(100)
                releaseSave.countDown()

                withTimeout(5_000) { connecting.await() }
                val deadline = System.currentTimeMillis() + 3_000
                while (received.size < 3 && System.currentTimeMillis() < deadline) delay(15)
                println("METRIC A-13-fifo: received=$received disconnectErrors=$disconnectErrors")
                assertEquals("Buffered frames must drain in strict FIFO order", listOf(1, 2, 3), received.toList())
                assertTrue("No EVENT_GAP or disconnect errors allowed: $disconnectErrors", disconnectErrors.isEmpty())
            } finally {
                releaseSave.countDown()
                client.close()
            }
        }
    }
}
