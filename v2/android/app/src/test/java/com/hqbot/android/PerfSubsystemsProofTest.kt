@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.hqbot.android

import android.app.Application
import android.content.Context
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Looper
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.hqbot.android.calls.CallHistory
import com.hqbot.android.calls.CallOwner
import com.hqbot.android.calls.CallRecord
import com.hqbot.android.claw.ClawFixture
import com.hqbot.android.claw.endpoint
import com.hqbot.android.claw.hello
import com.hqbot.android.groups.GROUP_META
import com.hqbot.android.groups.GroupFiles
import com.hqbot.android.groups.GroupsPage
import com.hqbot.android.groups.RoomBook
import com.hqbot.android.library.ArtifactIndex
import com.hqbot.android.library.LibraryClient
import com.hqbot.android.phone.PhoneAccess
import com.hqbot.android.phone.PhoneServiceModel
import com.hqbot.android.phone.studioProposal
import com.hqbot.android.projects.ChatPage
import com.hqbot.android.projects.DemoProjects
import com.hqbot.android.projects.Project
import com.hqbot.android.projects.ProjectCallbacks
import com.hqbot.android.projects.ProjectChat
import com.hqbot.android.projects.ProjectDetail
import com.hqbot.android.projects.ProjectDirectory
import com.hqbot.android.projects.ProjectFolder
import com.hqbot.android.projects.ProjectRoster
import com.hqbot.android.projects.ProjectSource
import com.hqbot.android.projects.ProjectsState
import com.hqbot.android.projects.SessionProjects
import com.hqbot.android.projects.projectSource
import com.hqbot.android.weblinks.WebLinkPreferences
import com.hqbot.android.weblinks.WebLinkPreviews
import com.hqbot.android.weblinks.WebLinkTransport
import com.hqbot.android.work.KANBAN
import com.hqbot.android.work.TASKS
import com.hqbot.android.work.WorkDrafts
import com.hqbot.android.work.WorkPage
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.util.Base64
import java.util.Collections
import java.util.Date
import java.util.Enumeration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

/**
 * Deterministic proof-first performance tests for HQ 2 Android Subsystems (A-6, A-7, A-9, A-10, A-11, A-12, A-14, A-15).
 * Fictional fixtures only. Every test fails against unmodified `main` with concrete before-metrics and passes after fixes.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PerfSubsystemsProofTest {

    @get:Rule
    val compose = createComposeRule()

    private open class FakeApi(
        override val accountId: String = "fictional-acct",
        override val profile: String = "default",
        override val profiles: List<String> = listOf("default"),
        override val demo: Boolean = false,
        override val readOnly: Boolean = false,
    ) : HqApi {
        override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
            JSONObject()
        override suspend fun rpc(method: String, params: JSONObject): JSONObject = JSONObject()
        override suspend fun download(path: String, profile: String): ByteArray = ByteArray(0)
        override suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String): JSONObject =
            JSONObject()
    }

    private class CountingMemoryStore : LocalStore {
        private val json = ConcurrentHashMap<String, JSONObject>()
        private val binary = ConcurrentHashMap<String, ByteArray>()
        val binaryReads = AtomicInteger(0)

        override fun read(key: String): JSONObject? = json[key]?.copyObject()
        override fun write(key: String, data: JSONObject) { json[key] = data.copyObject() }
        override fun remove(key: String) { json.remove(key); binary.remove(key) }
        override fun readBinary(key: String): ByteArray? {
            binaryReads.incrementAndGet()
            return binary[key]?.copyOf()
        }
        override fun writeBinary(key: String, data: ByteArray) { binary[key] = data.copyOf() }
        override fun removeHistory(account: String, legacy: Collection<String>) {
            json.keys.removeAll { it.startsWith("$account/history/") }
        }
        override fun removeAccount(account: String) {
            json.keys.removeAll { it.startsWith("$account/") }
            binary.keys.removeAll { it.startsWith("$account/") }
        }
    }

    /** In-memory AndroidKeyStore Provider that counts KeyStore getKey() lookups. */
    private class CountingAndroidKeyStore : AutoCloseable {
        val getKeyCalls = AtomicInteger(0)
        val keys = ConcurrentHashMap<String, SecretKey>()

        private val provider = object : Provider("AndroidKeyStore", 1.0, "Fictional counting AndroidKeyStore") {
            init {
                activeRef.set(this@CountingAndroidKeyStore)
                put("KeyStore.AndroidKeyStore", CountingKeyStoreSpi::class.java.name)
                put("KeyGenerator.AES", CountingKeyGeneratorSpi::class.java.name)
            }
        }

        init {
            Security.removeProvider("AndroidKeyStore")
            Security.insertProviderAt(provider, 1)
        }

        override fun close() {
            activeRef.compareAndSet(this, null)
            Security.removeProvider("AndroidKeyStore")
        }

        companion object {
            val activeRef = AtomicReference<CountingAndroidKeyStore?>(null)
        }

        class CountingKeyStoreSpi : KeyStoreSpi() {
            private val host get() = requireNotNull(activeRef.get())
            override fun engineGetKey(alias: String, password: CharArray?): Key? {
                host.getKeyCalls.incrementAndGet()
                return host.keys[alias]
            }
            override fun engineGetCertificateChain(alias: String): Array<Certificate>? = null
            override fun engineGetCertificate(alias: String): Certificate? = null
            override fun engineGetCreationDate(alias: String): Date = Date(0)
            override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<Certificate>?) {
                if (key is SecretKey) host.keys[alias] = key
            }
            override fun engineSetKeyEntry(alias: String, key: ByteArray, chain: Array<Certificate>?) {}
            override fun engineSetCertificateEntry(alias: String, cert: Certificate) {}
            override fun engineDeleteEntry(alias: String) { host.keys.remove(alias) }
            override fun engineAliases(): Enumeration<String> = Collections.enumeration(host.keys.keys)
            override fun engineContainsAlias(alias: String): Boolean = host.keys.containsKey(alias)
            override fun engineSize(): Int = host.keys.size
            override fun engineIsKeyEntry(alias: String): Boolean = host.keys.containsKey(alias)
            override fun engineIsCertificateEntry(alias: String): Boolean = false
            override fun engineGetCertificateAlias(cert: Certificate): String? = null
            override fun engineStore(stream: OutputStream?, password: CharArray?) {}
            override fun engineLoad(stream: InputStream?, password: CharArray?) {}
        }

        class CountingKeyGeneratorSpi : KeyGeneratorSpi() {
            private var alias: String = "default"
            override fun engineInit(random: SecureRandom?) {}
            override fun engineInit(params: AlgorithmParameterSpec?, random: SecureRandom?) {
                alias = params?.javaClass?.methods?.firstOrNull { it.name == "getKeystoreAlias" }
                    ?.invoke(params) as? String ?: "default"
            }
            override fun engineInit(keysize: Int, random: SecureRandom?) {}
            override fun engineGenerateKey(): SecretKey {
                val host = requireNotNull(activeRef.get())
                val raw = ByteArray(32) { (it * 7 + alias.hashCode()).toByte() }
                val key: SecretKey = SecretKeySpec(raw, "AES")
                host.keys[alias] = key
                return key
            }
        }
    }

    private fun samplePngBytes(color: Int = Color.BLUE, size: Int = 64): ByteArray {
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(color)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return out.toByteArray()
    }

    private fun samplePngDataUrl(color: Int = Color.BLUE, size: Int = 64): String =
        "data:image/png;base64," + Base64.getEncoder().encodeToString(samplePngBytes(color, size))

    // -----------------------------------------------------------------------------------------
    // A-6: Projects directory & detail
    // -----------------------------------------------------------------------------------------

    @Test
    fun a6_1_scopedSearchCapsUnresolvedMetadataLookups() = runBlocking {
        val detailCalls = AtomicInteger(0)
        val hits = JSONArray().apply {
            repeat(20) { i ->
                put(JSONObject().put("session_id", "hit-$i").put("snippet", "studio notes $i"))
            }
        }
        val searchApi = object : FakeApi(accountId = "acct-a6-search") {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
                when {
                    path.startsWith("/api/sessions/search") -> JSONObject().put("results", hits)
                    path.startsWith("/api/sessions/hit-") -> {
                        detailCalls.incrementAndGet()
                        val id = path.removePrefix("/api/sessions/")
                        JSONObject().put("id", id).put("cwd", "/work/studio")
                    }
                    else -> JSONObject()
                }
        }
        val project = Project(
            "proj-1", "Studio", "default", "/work/studio",
            folders = listOf(ProjectFolder("/work/studio", primary = true)),
        )
        val searchResult = projectSource(searchApi).search("studio", ProjectDirectory(listOf(project)), project)
        assertTrue(
            "A-6 search N+1: expected <= 8 metadata lookups for 20 unresolved hits (partial=true), got ${detailCalls.get()} (partial=${searchResult.partial})",
            detailCalls.get() <= 8 && searchResult.partial,
        )
    }

    @Test
    fun a6_2_sessionProjectsChatsParallelizesWithSemaphore3() = runBlocking {
        val activeBots = AtomicInteger(0)
        val peakBots = AtomicInteger(0)
        val owners = listOf("default", "ivy", "wren", "juno")
        val memberProjects = owners.map { owner ->
            Project(
                "shared-$owner", "Shared", owner, "/work/shared",
                folders = listOf(ProjectFolder("/work/shared", primary = true)),
                chats = listOf(ProjectChat("c-$owner", owner, "Chat $owner", cwd = "/work/shared")),
                count = 1,
            )
        }
        fun fakeMemberSource(row: Project): ProjectSource = object : ProjectSource by DemoProjects(row.profile) {
            override val profile: String = row.profile
            override suspend fun directory(includeRecents: Boolean) = ProjectDirectory(listOf(row))
            override suspend fun chats(project: Project, previous: ChatPage?): ChatPage {
                val now = activeBots.incrementAndGet()
                peakBots.updateAndGet { maxOf(it, now) }
                try {
                    delay(120)
                    return ChatPage(row.chats)
                } finally {
                    activeBots.decrementAndGet()
                }
            }
        }
        val sourcesByOwner = memberProjects.associate { it.profile to fakeMemberSource(it) }
        val roster = ProjectRoster(memberProjects.flatMap { it.chats }, emptySet(), owners.toSet())
        val sessionProjects = SessionProjects(sourcesByOwner.getValue("default"), { roster }) { owner ->
            sourcesByOwner.getValue(owner)
        }
        val combinedProject = sessionProjects.directory().projects.single()
        sessionProjects.chats(combinedProject)
        assertTrue(
            "A-6 multi-bot chats(): expected concurrent fan-out peak in 2..3 for 4 bots, got peak=${peakBots.get()}",
            peakBots.get() in 2..3,
        )
    }

    @Test
    fun a6_3_projectsStateUsesAccountScopedCacheWithRefreshBypass() = runBlocking {
        val dirCalls = AtomicInteger(0)
        val cacheApi = object : FakeApi(accountId = "acct-a6-cache-${System.nanoTime()}") {
            override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                "projects.list" -> {
                    dirCalls.incrementAndGet()
                    JSONObject().put("projects", JSONArray().put(
                        JSONObject().put("id", "p1").put("name", "Studio").put("primary_path", "/work/studio")
                    ))
                }
                "projects.tree" -> JSONObject().put("projects", JSONArray().put(
                    JSONObject().put("id", "p1").put("name", "Studio").put("primary_path", "/work/studio")
                ))
                "profiles.list" -> JSONObject().put("profiles", JSONArray().put(JSONObject().put("name", "default")))
                else -> JSONObject()
            }
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
                JSONObject().put("sessions", JSONArray())
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val state1 = ProjectsState(projectSource(cacheApi), scope, mutableStateOf(null))
            state1.read()
            val afterFirst = dirCalls.get()
            val state2 = ProjectsState(projectSource(cacheApi), scope, mutableStateOf(null))
            state2.read()
            val afterSecond = dirCalls.get()
            assertEquals(
                "A-6 directory cache: expected second ProjectsState.read() to hit SWR/TTL cache (1 RPC), got $afterSecond (first=$afterFirst)",
                1,
                afterSecond,
            )
            state2.refresh()
            state2.read()
            assertEquals(
                "A-6 explicit refresh: expected refresh() to bypass cache and fetch fresh (2 RPCs), got ${dirCalls.get()}",
                2,
                dirCalls.get(),
            )
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun a6_4_projectDetailEmitsActiveSessionsWithoutBlockingOnArchived() {
        val archivedGate = CompletableDeferred<Unit>()
        val fullApi = object : FakeApi(accountId = "acct-a6-progressive-${System.nanoTime()}") {
            override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                "projects.list", "projects.tree" -> JSONObject().put("projects", JSONArray().put(
                    JSONObject().put("id", "p1").put("name", "Studio").put(
                        "folders",
                        JSONArray().put(JSONObject().put("path", "/work/studio").put("is_primary", true)),
                    )
                ))
                "profiles.list" -> JSONObject().put("profiles", JSONArray().put(JSONObject().put("name", "default")))
                "projects.project_sessions" -> JSONObject().put(
                    "project",
                    JSONObject().put("id", "p1").put("previewSessions", JSONArray().put(
                        JSONObject().put("id", "active-1").put("title", "Active Sprint Chat").put("cwd", "/work/studio")
                    )),
                )
                else -> JSONObject()
            }
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject {
                if ("archived=only" in path) {
                    archivedGate.await()
                    return JSONObject().put("sessions", JSONArray().put(
                        JSONObject().put("id", "old-1").put("title", "Archived Notes").put("cwd", "/work/studio")
                    ))
                }
                return JSONObject().put("sessions", JSONArray())
            }
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val readyState = ProjectsState(projectSource(fullApi), scope, mutableStateOf("p1"))
        runBlocking { readyState.read() }
        try {
            compose.setContent {
                Column {
                    ProjectDetail(
                        state = readyState,
                        project = readyState.directory!!.projects.single(),
                        directory = readyState.directory!!,
                        query = "",
                        changeQuery = {},
                        search = FocusRequester(),
                        callbacks = ProjectCallbacks({ _, _ -> }, { _, _ -> }, {}),
                        canStart = true,
                        onBack = null,
                    )
                }
            }
            // Active session MUST paint immediately while archived=only is still held on archivedGate
            compose.waitUntil(timeoutMillis = 2_000L) {
                runCatching { compose.onNodeWithText("Active Sprint Chat").assertExists(); true }.getOrDefault(false)
            }
            archivedGate.complete(Unit)
            // Archived sessions merge into the collapsed "Done" group; expand it and verify Archived Notes merged in
            compose.waitUntil(timeoutMillis = 2_000L) {
                runCatching { compose.onNodeWithText("Done · 1").assertExists(); true }.getOrDefault(false)
            }
            compose.onNodeWithText("Done · 1").performClick()
            compose.waitForIdle()
            compose.onAllNodes(hasScrollAction())[0].performScrollToNode(hasText("Archived Notes"))
            compose.onNodeWithText("Archived Notes").assertExists()
        } finally {
            archivedGate.complete(Unit)
            scope.cancel()
        }
    }

    // -----------------------------------------------------------------------------------------
    // A-7: ArtifactIndex bounded per-chat pagination + account-keyed LRU cache + singleflight
    // -----------------------------------------------------------------------------------------

    private fun makeArtifactApi(accountId: String, messageCalls: AtomicInteger, pageDelayMs: Long = 0L) =
        object : FakeApi(accountId = accountId, profile = "Studio", profiles = listOf("Studio")) {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject {
                if (path.startsWith("/api/profiles/sessions")) {
                    val items = JSONArray()
                    repeat(4) { i ->
                        items.put(JSONObject()
                            .put("session_id", "chat-$i")
                            .put("last_active", 1_730_000_000L + i)
                            .put("message_count", 1500)
                            .put("title", "Design $i")
                            .put("cwd", "/Studio"))
                    }
                    return JSONObject().put("sessions", items)
                }
                if ("/messages?" in path) {
                    if (pageDelayMs > 0) delay(pageDelayMs)
                    messageCalls.incrementAndGet()
                    val offset = Regex("offset=(\\d+)").find(path)?.groupValues?.get(1)?.toInt() ?: 0
                    val pageIndex = offset / 100
                    val messages = JSONArray()
                    repeat(100) { m ->
                        val msgId = offset + m
                        val text = if (m == 0) "MEDIA:/Studio/page-$pageIndex.md" else "plain text $msgId"
                        messages.put(JSONObject().put("id", "m-$msgId").put("role", "assistant").put("content", text))
                    }
                    val nextOffset = offset + 100
                    return JSONObject()
                        .put("messages", messages)
                        .put("pagination", JSONObject().put("limit", 100).put("total", 1500).put("has_more", nextOffset < 1500))
                }
                return JSONObject()
            }
        }

    @Test
    fun a7_1_artifactIndexBoundsDefaultPerChatScanDepth() = runBlocking {
        val messageCalls = AtomicInteger(0)
        val acct = "acct-a7-depth-${System.nanoTime()}"
        val shelf = ArtifactIndex(LibraryClient(makeArtifactApi(acct, messageCalls), session = "chat-0"))
            .load(listOf("Studio"))
        assertEquals(4, shelf.scanned)
        assertTrue(
            "A-7 bounded scan depth: expected <= 12 message page calls for 4x15-page chats, got ${messageCalls.get()}",
            messageCalls.get() <= 12,
        )
    }

    @Test
    fun a7_2_artifactIndexPersistsAccountCacheAcrossHostsAndSingleflights() = runBlocking {
        val messageCalls = AtomicInteger(0)
        val acct = "acct-a7-lru-${System.nanoTime()}"
        ArtifactIndex(LibraryClient(makeArtifactApi(acct, messageCalls), session = "chat-0")).load(listOf("Studio"))
        val afterFirst = messageCalls.get()
        // New ArtifactIndex on chat switch (different sessionId, same account) must hit account LRU cache
        val second = ArtifactIndex(LibraryClient(makeArtifactApi(acct, messageCalls), session = "chat-1")).load(listOf("Studio"))
        val secondDelta = messageCalls.get() - afterFirst
        assertEquals(4, second.scanned)
        assertEquals(
            "A-7 persistent account LRU cache: expected 0 message calls after LibraryHost recreation, got $secondDelta (first=$afterFirst)",
            0,
            secondDelta,
        )

        // Per-chat singleflight across 2 concurrent ArtifactIndex loads for a fresh account
        val flightCalls = AtomicInteger(0)
        val flightAcct = "acct-a7-flight-${System.nanoTime()}"
        val a = async { ArtifactIndex(LibraryClient(makeArtifactApi(flightAcct, flightCalls, 40L))).load(listOf("Studio")) }
        val b = async { ArtifactIndex(LibraryClient(makeArtifactApi(flightAcct, flightCalls, 40L))).load(listOf("Studio")) }
        awaitAll(a, b)
        assertTrue(
            "A-7 per-chat singleflight: expected <= 12 message calls across 2 concurrent loads of 4 chats, got ${flightCalls.get()}",
            flightCalls.get() <= 12,
        )
    }

    // -----------------------------------------------------------------------------------------
    // A-9: Portrait LRU cache, Async HeadArt, WithAppearance chat isolation, Full-size Backdrop LRU
    // -----------------------------------------------------------------------------------------

    @Test
    fun a9_1_decodePortraitUsesLruCache() {
        val dataUrl = samplePngDataUrl(Color.MAGENTA, 64)
        val decoded = (1..20).map { requireNotNull(decodePortrait(dataUrl)) }
        val uniqueBitmaps = decoded.map { System.identityHashCode(it) }.toSet().size
        assertEquals(
            "A-9 portrait LRU cache: expected 1 cached Bitmap instance across 20 decodePortrait() calls, got $uniqueBitmaps",
            1,
            uniqueBitmaps,
        )
    }

    @Test
    fun a9_2_headArtDoesNotSynchronouslyReadAssetsInConstructor() {
        val syncHeadArtFailed = runCatching { HeadArt(Resources.getSystem().assets) }.isFailure
        assertFalse(
            "A-9 async HeadArt: HeadArt() synchronously opened hq-art.json on the calling thread",
            syncHeadArtFailed,
        )
    }

    @Test
    fun a9_3_withAppearanceIgnoresStreamingChatMutations() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val store = CountingMemoryStore()
        val model = HqModel(app, store)
        val appearanceExecutions = AtomicInteger(0)
        val countingContext = object : android.content.ContextWrapper(app) {
            override fun getAssets(): android.content.res.AssetManager {
                appearanceExecutions.incrementAndGet()
                return super.getAssets()
            }
        }
        compose.setContent {
            if (model.account != null && model.bot != null) {
                CompositionLocalProvider(androidx.compose.ui.platform.LocalContext provides countingContext) {
                    WithAppearance(model) { }
                }
            }
        }
        compose.waitUntil(timeoutMillis = 5_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            !model.switching
        }
        compose.runOnUiThread { model.demo() }
        compose.waitUntil(timeoutMillis = 5_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            model.account != null && model.bot != null && appearanceExecutions.get() > 0
        }
        val bot = requireNotNull(model.bot)
        val thread = model.threads.firstOrNull { it.profile == bot.key }
            ?: ThreadRef(bot.key, "chat-1", "Streaming Chat")
        compose.runOnUiThread {
            model.chats[thread.key] = ChatSnapshot(thread, thread.sid, listOf(Bubble("b1", "assistant", "Hi", partial = true)), running = true)
        }
        compose.waitForIdle()
        val before = appearanceExecutions.get()
        for (i in 1..5) {
            compose.runOnUiThread {
                model.chats[thread.key] = ChatSnapshot(
                    thread, thread.sid,
                    listOf(Bubble("b1", "assistant", "Streaming token $i", partial = true)),
                    running = true,
                )
            }
            compose.waitForIdle()
        }
        val extraRecompositions = appearanceExecutions.get() - before
        assertEquals(
            "A-9 WithAppearance chat isolation: expected 0 recompositions on 5 m.chats streaming updates, got $extraRecompositions",
            0,
            extraRecompositions,
        )
    }

    @Test
    fun a9_4_backgroundArtCachesFullSizeBackdrop() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val store = CountingMemoryStore()
        val backdropId = "11111111-1111-4111-8111-111111111111"
        val model = HqModel(app, store)
        var showBackdrop by mutableStateOf(false)
        val fullBackdrop = Backdrop("photo", 20, photo = backdropId)
        compose.setContent {
            if (model.account != null && model.bot != null) {
                WithAppearance(model) {
                    if (showBackdrop) {
                        BackgroundArt(model, fullBackdrop, Modifier.size(120.dp), thumbnail = false)
                    }
                }
            }
        }
        compose.waitUntil(timeoutMillis = 5_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            !model.switching
        }
        compose.runOnUiThread { model.demo() }
        compose.waitUntil(timeoutMillis = 5_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            model.account != null && model.bot != null
        }
        compose.runOnUiThread {
            model.navigate(BackgroundPlace.APP.route)
            model.saveLook(BackgroundPlace.APP, "", fullBackdrop, samplePngBytes(Color.CYAN, 128))
            showBackdrop = true
        }
        compose.waitUntil(timeoutMillis = 3_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            store.binaryReads.get() >= 1
        }
        Thread.sleep(150)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()
        val readsAfterFirst = store.binaryReads.get()
        compose.runOnUiThread { showBackdrop = false }
        compose.waitForIdle()
        compose.runOnUiThread { showBackdrop = true }
        compose.waitForIdle()
        Thread.sleep(150)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()
        val readsAfterRemount = store.binaryReads.get()
        assertEquals(
            "A-9 full-size backdrop LRU: expected $readsAfterFirst disk read across unmount+remount, got $readsAfterRemount",
            readsAfterFirst,
            readsAfterRemount,
        )
    }

    // -----------------------------------------------------------------------------------------
    // A-10: GatewayRooms TTL/singleflight cache + GroupFiles & CallHistory SecretKey caching
    // -----------------------------------------------------------------------------------------

    @Test
    fun a10_1_gatewayRoomsUsesTtlCacheAcrossTabSwitches() = runBlocking {
        val registryCalls = AtomicInteger(0)
        val roomsApi = object : FakeApi(
            accountId = "acct-a10-${System.nanoTime()}", profile = "default", profiles = listOf("default", "ivy")
        ) {
            override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                "profiles.list" -> {
                    registryCalls.incrementAndGet()
                    JSONObject().put("profiles", JSONArray()
                        .put(JSONObject().put("name", "default").put("ui_meta", JSONObject()))
                        .put(JSONObject().put("name", "ivy").put("ui_meta", JSONObject())))
                }
                "runtime.describe" -> JSONObject().put("methods", JSONArray())
                else -> JSONObject()
            }
        }
        repeat(4) {
            visibleGatewayRooms(roomsApi, app = null, current = { true }, inbox = null)
        }
        assertEquals(
            "A-10 GatewayRooms TTL cache: expected 1 registry fetch across 4 rapid tab-switch calls, got ${registryCalls.get()}",
            1,
            registryCalls.get(),
        )
    }

    @Test
    fun a10_2_groupFilesAndCallHistoryCacheKeystoreSecretKey() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        CountingAndroidKeyStore().use { ks ->
            val acct = "acct-a10-ks-${System.nanoTime()}"
            val writer = GroupFiles(context, acct)
            writer.write("room-1", RoomBook(pinned = 100L))
            repeat(50) {
                val book = GroupFiles(context, acct).read("room-1")
                assertEquals(100L, book?.pinned)
            }
            val groupLookups = ks.getKeyCalls.get()
            assertTrue(
                "A-10 GroupFiles SecretKey cache: expected <= 2 KeyStore getKey() calls for 1 write + 50 reads, got $groupLookups",
                groupLookups <= 2,
            )

            ks.getKeyCalls.set(0)
            val owner = CallOwner(acct, "default", "sid-1", demo = false)
            val history = CallHistory(context, owner)
            history.ended(CallRecord("c1", 1000L, 12L, 1, 1, false, emptyList()))
            repeat(10) { history.records() }
            val callLookups = ks.getKeyCalls.get()
            assertTrue(
                "A-10 CallHistory SecretKey cache: expected <= 2 KeyStore getKey() calls for 1 save + 10 reads, got $callLookups",
                callLookups <= 2,
            )
            CallHistory.forget(context, acct)
            writer.forget()
        }
    }

    // -----------------------------------------------------------------------------------------
    // A-11: OpenClaw concurrent per-agent fan-out (Semaphore(3)) + reuse fresh global sessions.list
    // -----------------------------------------------------------------------------------------

    @Test
    fun a11_1_clawGatewayReusesFreshGlobalSessionsListFromBots() = runBlocking {
        ClawFixture().use { wire ->
            ClawConnection(
                base = endpoint,
                credentials = obj("token" to "fictional-token"),
                saveChecked = { _, commit -> commit() },
                emit = { _, _ -> },
                disconnected = {},
                factory = wire.factory,
            ).use { conn ->
                val gw = ClawGateway("acct-a11-reuse", "alpha", conn)
                wire.enqueue()
                val connectJob = async { gw.connect() }
                wire.next("connect").ok(hello(methods = listOf("agents.list", "sessions.list")))
                connectJob.await()

                val agentIds = listOf("alpha", "beta", "gamma", "delta")
                val agentsPayload = obj(
                    "defaultId" to "alpha",
                    "agents" to JSONArray(agentIds.map { obj("id" to it, "name" to it) }),
                )
                val globalSessions = obj(
                    "hasMore" to false,
                    "sessions" to JSONArray(agentIds.map { id ->
                        obj("key" to "agent:$id:side-1", "agentId" to id, "label" to "Notes $id", "updatedAt" to 1_800_000_000_000L)
                    }),
                )

                val botsJob = async { gw.bots() }
                wire.next("agents.list").ok(agentsPayload)
                wire.next("sessions.list").ok(globalSessions)
                botsJob.await()

                val syncJob = async { gw.syncSessions(emptyList()) }
                val responder = launch {
                    while (true) {
                        val req = runCatching { withTimeout(250) { wire.next("sessions.list") } }.getOrNull() ?: break
                        val agent = req.params.optString("agentId", "alpha")
                        req.ok(obj("hasMore" to false, "sessions" to JSONArray().put(
                            obj("key" to "agent:$agent:side-1", "agentId" to agent, "label" to "Notes $agent")
                        )))
                    }
                }
                val (synced, failed) = syncJob.await()
                responder.cancel()
                assertTrue(failed.isEmpty())
                assertTrue(synced.size >= 4)
                val listCallsAfterConnect = wire.methods.count { it == "sessions.list" }
                assertEquals(
                    "A-11 global sessions.list reuse: expected 1 sessions.list RPC across bots()+syncSessions(), got $listCallsAfterConnect",
                    1,
                    listCallsAfterConnect,
                )
            }
        }
    }

    @Test
    fun a11_2_clawGatewayFansOutPerAgentRpcsConcurrently() = runBlocking {
        ClawFixture().use { wire ->
            ClawConnection(
                base = endpoint,
                credentials = obj("token" to "fictional-token"),
                saveChecked = { _, commit -> commit() },
                emit = { _, _ -> },
                disconnected = {},
                factory = wire.factory,
            ).use { conn ->
                val gw = ClawGateway("acct-a11-fanout", "alpha", conn)
                wire.enqueue()
                val connectJob = async { gw.connect() }
                wire.next("connect").ok(hello(methods = listOf("agents.list", "sessions.list")))
                connectJob.await()

                val agentIds = listOf("alpha", "beta", "gamma", "delta")
                val agentsPayload = obj(
                    "defaultId" to "alpha",
                    "agents" to JSONArray(agentIds.map { obj("id" to it, "name" to it) }),
                )
                val botsJob = async { gw.bots() }
                wire.next("agents.list").ok(agentsPayload)
                wire.next("sessions.list").ok(obj("sessions" to JSONArray()))
                botsJob.await()

                val inFlight = mutableListOf<ClawFixture.Call>()
                val searchJob = async { gw.search("Notes") }
                val first = wire.next("sessions.list")
                inFlight += first
                while (inFlight.size < 3) {
                    val more = runCatching { withTimeout(300) { wire.next("sessions.list") } }.getOrNull() ?: break
                    inFlight += more
                }
                val peakInFlight = inFlight.size
                for (call in inFlight.drop(1)) {
                    val agent = call.params.optString("agentId")
                    call.ok(obj("hasMore" to false, "sessions" to JSONArray().put(
                        obj("key" to "agent:$agent:side-1", "agentId" to agent, "label" to "Notes $agent")
                    )))
                }
                val fourth = runCatching { withTimeout(300) { wire.next("sessions.list") } }.getOrNull()
                if (fourth != null) {
                    val agent = fourth.params.optString("agentId")
                    fourth.ok(obj("hasMore" to false, "sessions" to JSONArray().put(
                        obj("key" to "agent:$agent:side-1", "agentId" to agent, "label" to "Notes $agent")
                    )))
                }
                val firstAgent = first.params.optString("agentId")
                first.ok(obj("hasMore" to false, "sessions" to JSONArray().put(
                    obj("key" to "agent:$firstAgent:side-1", "agentId" to firstAgent, "label" to "Notes $firstAgent")
                )))
                while (!searchJob.isCompleted) {
                    val straggler = runCatching { withTimeout(300) { wire.next("sessions.list") } }.getOrNull() ?: break
                    val agent = straggler.params.optString("agentId")
                    straggler.ok(obj("hasMore" to false, "sessions" to JSONArray().put(
                        obj("key" to "agent:$agent:side-1", "agentId" to agent, "label" to "Notes $agent")
                    )))
                }
                val hits = searchJob.await()
                assertEquals(4, hits.size)
                assertTrue(
                    "A-11 concurrent fan-out: expected 2..3 concurrent per-agent RPCs while 1st agent is slow, got peakInFlight=$peakInFlight",
                    peakInFlight in 2..3,
                )
            }
        }
    }

    // -----------------------------------------------------------------------------------------
    // A-12: OkHttpClient dispatcher executorService shutdown on close()
    // -----------------------------------------------------------------------------------------

    @Test
    fun a12_okHttpDispatchersShutDownOnClose() {
        val devClient = OkHttpClient.Builder().build()
        val devExec = devClient.dispatcher.executorService
        DevelopmentReader(5173, devClient, { true }).close()

        val target = SshTarget.checked("example.local", 22, "alex", 9119)
        val tunnel = SshTunnel(SshSignIn(target, "SHA256:" + "A".repeat(43), "", "fictional"))
        val sshExec = tunnel.client.dispatcher.executorService
        tunnel.close()

        val previews = WebLinkPreviews.forDevice(WebLinkPreferences.ReviewedTitles)
        val transportField = WebLinkPreviews::class.java.getDeclaredField("transport").apply { isAccessible = true }
        val transport = transportField.get(previews) as WebLinkTransport
        val getBase = WebLinkTransport::class.java.getDeclaredMethod("getBase").apply { isAccessible = true }
        val webClient = getBase.invoke(transport) as OkHttpClient
        val webExec = webClient.dispatcher.executorService
        previews.close()

        assertTrue(
            "A-12 OkHttp dispatcher shutdown: devShutdown=${devExec.isShutdown}, sshShutdown=${sshExec.isShutdown}, webLinksShutdown=${webExec.isShutdown}",
            devExec.isShutdown && sshExec.isShutdown && webExec.isShutdown,
        )
    }

    // -----------------------------------------------------------------------------------------
    // A-14: Compose LazyColumn/LazyRow stable keys & hoisted DateTimeFormatters
    // -----------------------------------------------------------------------------------------

    @Test
    fun a14_1_workTasksPreservesViewportAnchorWithStableKeys() {
        val today = java.time.LocalDate.now().toString()
        fun taskRow(id: String, title: String, pos: Double) = JSONObject()
            .put("id", id).put("title", title).put("status", "open")
            .put("due", today).put("position", pos)
        val taskList = AtomicReference<List<JSONObject>>(
            (1..20).map { i -> taskRow("task-$i", "Studio Task $i", i.toDouble()) }
        )
        val fetches = AtomicInteger(0)
        val tasksApi = object : FakeApi(accountId = "acct-a14-tasks", profile = "default", profiles = listOf("default")) {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
                when {
                    path.startsWith(TASKS) -> {
                        fetches.incrementAndGet()
                        JSONObject()
                            .put("tasks", JSONArray(taskList.get()))
                            .put("goals", JSONArray())
                            .put("sections", JSONArray())
                    }
                    else -> JSONObject()
                }
        }
        compose.setContent {
            WorkPage("tasks", tasksApi, WorkDrafts(), {})
        }
        compose.waitUntil(timeoutMillis = 3_000L) {
            runCatching { compose.onNodeWithText("Studio Task 1").assertExists(); true }.getOrDefault(false)
        }
        // Scroll LazyColumn down so Studio Task 12 is anchored in the viewport
        compose.onNodeWithTag("tasks.list").performScrollToIndex(11)
        compose.waitForIdle()
        val anchorBefore = compose.onNodeWithText("Studio Task 12").getUnclippedBoundsInRoot().top

        // Prepend 5 new tasks above existing items and refresh via menu -> stable keys keep Studio Task 12 anchored
        taskList.set(
            (1..5).map { i -> taskRow("new-$i", "New Urgent $i", -10.0 + i) } + taskList.get()
        )
        val beforeFetches = fetches.get()
        compose.onNodeWithTag("tasks.view").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Refresh tasks and goals").performClick()
        compose.waitUntil(timeoutMillis = 3_000L) { fetches.get() > beforeFetches }
        compose.waitForIdle()

        val anchorAfter = runCatching {
            compose.onNodeWithText("Studio Task 12").getUnclippedBoundsInRoot().top
        }.getOrNull()
        assertTrue(
            "A-14 WorkTasks stable LazyColumn keys: prepending 5 tasks shifted Studio Task 12 anchor from $anchorBefore to $anchorAfter",
            anchorAfter != null && kotlin.math.abs((anchorAfter - anchorBefore).value) < 4f,
        )
    }

    @Test
    fun a14_2_hotListsHaveKeysAndFormattersAreHoisted() {
        val root = File("src/main/java/com/hqbot/android")
        val targetFiles = listOf(
            "work/WorkTasks.kt",
            "work/WorkKanban.kt",
            "clawpages/ClawWorkspace.kt",
            "Insights.kt",
            "BotInfo.kt",
            "projects/ProjectDetail.kt",
        )
        val unkeyedPattern = Regex("""\b(items|itemsIndexed)\s*\(([^){}]*)\)\s*\{""")
        val unkeyedFindings = mutableListOf<String>()
        val inlineFormatterFindings = mutableListOf<String>()
        for (rel in targetFiles) {
            val file = File(root, rel)
            assertTrue("Expected source file $rel", file.exists())
            file.readLines().forEachIndexed { idx, line ->
                val m = unkeyedPattern.find(line)
                if (m != null && !m.groupValues[2].contains("key")) {
                    unkeyedFindings += "$rel:${idx + 1}: ${line.trim()}"
                }
                if (line.contains("DateTimeFormatter.ofPattern(") && !line.trimStart().startsWith("private val ")) {
                    inlineFormatterFindings += "$rel:${idx + 1}: ${line.trim()}"
                }
            }
        }
        assertTrue(
            "A-14 unkeyed items=${unkeyedFindings.size}, inlineFormatters=${inlineFormatterFindings.size}: " +
                (unkeyedFindings.take(5) + inlineFormatterFindings.take(3)).joinToString("; "),
            unkeyedFindings.isEmpty() && inlineFormatterFindings.isEmpty(),
        )
    }

    // -----------------------------------------------------------------------------------------
    // A-15: Managed scopes & bounded/suspended pollers
    // -----------------------------------------------------------------------------------------

    @Test
    fun a15_1_phoneMonitorSuspendsWhenBackgrounded() = runTest {
        val owner = CallOwner("acct-a15-phone", "ivy", "chat-1", demo = true)
        val accessCalls = AtomicInteger(0)
        val model = PhoneServiceModel(
            accountId = owner.account,
            demo = true,
            vault = null,
            access = {
                accessCalls.incrementAndGet()
                PhoneAccess(owner, writable = true, foreground = false)
            },
        )
        val job = launch { model.monitor() }
        advanceTimeBy(60_000L)
        runCurrent()
        job.cancel()
        model.close()
        assertTrue(
            "A-15 PhoneServiceModel.monitor(): expected <= 2 access() checks over 60s when backgrounded, got ${accessCalls.get()}",
            accessCalls.get() <= 2,
        )

        // Wakeup assertion: active call stays suspended while backgrounded, then immediately resumes polling on foreground false -> true.
        var foreground = true
        val live = PhoneServiceModel(
            accountId = "acct-a15-phone-wake",
            demo = true,
            vault = null,
            access = { PhoneAccess(owner.copy(account = "acct-a15-phone-wake"), writable = true, foreground = foreground) },
        )
        val liveOwner = owner.copy(account = "acct-a15-phone-wake")
        val review = live.prepareCall(liveOwner, studioProposal)
        val placed = live.placeCall(liveOwner, review.token)
        assertEquals("ringing", placed.state)

        foreground = false
        val wakeJob = launch { live.monitor() }
        advanceTimeBy(15_000L)
        runCurrent()
        assertEquals("ringing", live.view(liveOwner)?.active?.call?.state)

        foreground = true
        live.view(liveOwner)
        val deadline = System.nanoTime() + 2_000_000_000L
        while (System.nanoTime() < deadline && live.view(liveOwner)?.active?.call?.state == "ringing") {
            runCurrent()
            Thread.sleep(10)
        }
        val afterWake = live.view(liveOwner)?.active?.call
        wakeJob.cancel()
        live.close()
        assertTrue(
            "A-15 PhoneServiceModel.monitor() wakeup: expected monitor() to resume polling when foreground transitioned false -> true, got state=${afterWake?.state} question=${afterWake?.question}",
            afterWake != null && (afterWake.state != "ringing" || afterWake.question != null),
        )
    }

    @Test
    fun a15_2_taskRemindersAndCallHistoryManageCancellableScopes() {
        val root = File("src/main/java/com/hqbot/android")
        val adHocScope = Regex("""CoroutineScope\([^\n]*\)\.launch""")
        val unmanaged = listOf("TaskReminders.kt", "calls/CallHistory.kt").filter { rel ->
            val text = File(root, rel).readText()
            adHocScope.containsMatchIn(text)
        }
        assertTrue(
            "A-15 unmanaged fire-and-forget CoroutineScope(...).launch in: $unmanaged",
            unmanaged.isEmpty(),
        )
    }

    @Test
    fun a15_3_kanbanCardDetailsPollsCardOnlyWithoutRefreshingBoard() {
        val boardFetches = AtomicInteger(0)
        val detailFetches = AtomicInteger(0)
        val seenPaths = Collections.synchronizedList(mutableListOf<String>())
        val cardStatus = AtomicReference("running")

        val api = object : FakeApi(accountId = "acct-a15-kanban", profile = "default", profiles = listOf("default")) {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject {
                seenPaths += "$method $path"
                return when {
                    path == "$KANBAN/boards" -> {
                        boardFetches.incrementAndGet()
                        JSONObject().put("current", "main").put("boards", JSONArray().put(
                            JSONObject().put("slug", "main").put("name", "Studio Board").put("is_current", true)
                        ))
                    }
                    path == "$KANBAN/profiles" -> JSONObject().put("profiles", JSONArray().put(JSONObject().put("name", "default")))
                    path == "$KANBAN/orchestration" -> JSONObject().put("resolved_default_assignee", "default")
                    path.startsWith("$KANBAN/board") -> JSONObject().put("columns", JSONArray().put(
                        JSONObject().put("name", "running").put("tasks", JSONArray().put(
                            JSONObject().put("id", "card-1").put("title", "Build Report").put("status", cardStatus.get())
                                .put("assignee", "default").put("priority", 1)
                        ))
                    ))
                    path.startsWith("$KANBAN/tasks/card-1") -> {
                        detailFetches.incrementAndGet()
                        JSONObject().put("task", JSONObject()
                            .put("id", "card-1").put("title", "Build Report").put("status", cardStatus.get())
                            .put("assignee", "default").put("priority", 1).put("latest_summary", "Working..."))
                            .put("comments", JSONArray()).put("events", JSONArray()).put("runs", JSONArray())
                    }
                    else -> JSONObject()
                }
            }
        }

        val focusedWindow = object : WindowInfo {
            override val isWindowFocused: Boolean = true
        }
        compose.setContent {
            CompositionLocalProvider(LocalWindowInfo provides focusedWindow) {
                WorkPage("kanban", api, WorkDrafts(), {})
            }
        }
        compose.waitUntil(timeoutMillis = 3_000L) {
            runCatching { compose.onNodeWithTag("kanban.card.card-1").assertExists(); true }.getOrDefault(false)
        }
        compose.onNodeWithTag("kanban.card.card-1").performClick()
        compose.waitForIdle()
        assertTrue(
            "Expected CardDetails to fetch card-1 (seenPaths=$seenPaths)",
            runCatching { compose.waitUntil(timeoutMillis = 3_000L) { detailFetches.get() >= 1 }; true }.getOrDefault(false),
        )
        val boardsBeforePoll = boardFetches.get()
        val detailsBeforePoll = detailFetches.get()

        compose.mainClock.advanceTimeBy(16_000L)
        compose.waitUntil(timeoutMillis = 3_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            detailFetches.get() >= detailsBeforePoll + 1
        }
        compose.mainClock.advanceTimeBy(16_000L)
        compose.waitUntil(timeoutMillis = 3_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            detailFetches.get() >= detailsBeforePoll + 2
        }
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()

        val redundantBoardRefreshes = boardFetches.get() - boardsBeforePoll
        assertEquals(
            "A-15 WorkKanban CardDetails: expected 0 parent board refreshes while running card status/summary unchanged across 2 polls, got $redundantBoardRefreshes (details=${detailFetches.get()})",
            0,
            redundantBoardRefreshes,
        )

        cardStatus.set("review")
        val detailsBeforeChange = detailFetches.get()
        compose.mainClock.advanceTimeBy(16_000L)
        compose.waitUntil(timeoutMillis = 3_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            detailFetches.get() >= detailsBeforeChange + 1
        }
        compose.waitUntil(timeoutMillis = 3_000L) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            boardFetches.get() >= boardsBeforePoll + 1
        }
        assertEquals(boardsBeforePoll + 1, boardFetches.get())
    }

    @Test
    fun a15_4_groupsPageReducesIdleRoomPolling() {
        CountingAndroidKeyStore().use {
            val roomLoads = AtomicInteger(0)
            val mirror = JSONObject()
                .put("version", 3)
                .put("deleted", JSONObject())
                .put("rooms", JSONObject().put(
                    "id:design-sync",
                    JSONObject()
                        .put("name", "Design Sync")
                        .put("roomId", "design-sync")
                        .put("revision", 1)
                        .put("members", JSONArray()
                            .put(JSONObject().put("name", "default"))
                            .put(JSONObject().put("name", "ivy")))
                        .put("log", JSONArray()),
                ))
            val groupApi = object : FakeApi(
                accountId = "acct-a15-groups-${System.nanoTime()}", profile = "default", profiles = listOf("default", "ivy")
            ) {
                override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                    "profiles.list" -> {
                        roomLoads.incrementAndGet()
                        JSONObject().put("profiles", JSONArray()
                            .put(JSONObject().put("name", "default").put("ui_meta", JSONObject().put(GROUP_META, mirror)))
                            .put(JSONObject().put("name", "ivy").put("ui_meta", JSONObject())))
                    }
                    "runtime.describe" -> JSONObject().put("methods", JSONArray())
                    else -> JSONObject()
                }
            }
            compose.setContent {
                GroupsPage(api = groupApi, onDraft = {})
            }
            compose.waitUntil(timeoutMillis = 3_000L) {
                runCatching { compose.onNodeWithText("Design Sync").assertExists(); true }.getOrDefault(false)
            }
            compose.onNodeWithText("Design Sync").performClick()
            compose.waitUntil(timeoutMillis = 3_000L) { roomLoads.get() >= 2 }
            compose.waitForIdle()
            val loadsAtOpen = roomLoads.get()

            repeat(5) {
                compose.mainClock.advanceTimeBy(6_100L)
                compose.waitForIdle()
            }
            val idlePolls = roomLoads.get() - loadsAtOpen
            assertTrue(
                "A-15 GroupsPage idle room polling: expected <= 2 polls over 30s, got $idlePolls",
                idlePolls <= 2,
            )
        }
    }
}
