@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package com.hqbot.android

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import androidx.compose.runtime.mutableStateOf
import androidx.test.core.app.ApplicationProvider
import com.hqbot.android.calls.CallOwner
import com.hqbot.android.groups.GROUP_META
import com.hqbot.android.groups.GroupFiles
import com.hqbot.android.groups.RoomBook
import com.hqbot.android.library.ArtifactIndex
import com.hqbot.android.library.ArtifactIndexStore
import com.hqbot.android.library.LibraryClient
import com.hqbot.android.phone.PhoneAccess
import com.hqbot.android.phone.PhoneServiceModel
import com.hqbot.android.phone.studioProposal
import com.hqbot.android.projects.DemoProjects
import com.hqbot.android.projects.Project
import com.hqbot.android.projects.ProjectChat
import com.hqbot.android.projects.ProjectDirectory
import com.hqbot.android.projects.ProjectDirectoryCache
import com.hqbot.android.projects.ProjectFailure
import com.hqbot.android.projects.ProjectFolder
import com.hqbot.android.projects.ProjectRoster
import com.hqbot.android.projects.ProjectSource
import com.hqbot.android.projects.ProjectsState
import com.hqbot.android.projects.SessionProjects
import com.hqbot.android.projects.projectSource
import java.io.ByteArrayOutputStream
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
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Targeted regression tests for all verification findings (#72) across HQ 2 Android subsystems:
 * - Defect 1: PhoneServiceModel.monitor() foreground wakeup (accessFlow, notifyAccessChanged, 30s safety cap, close)
 * - Defect 2a/2b: GatewayProjects cache-hit restoreDirectory() & SessionProjects non-blocking cache hit + peer failure safety
 * - Defect 3a/3b: ArtifactIndexStore generation fencing across clear/switch & chatFiles() messageCount > total clamp
 * - Defect 4a/4b/4c/4d: GatewayRoomsCache.bookMeta invalidation, 5-cache cross-account/sign-out cleanup,
 *   BackdropCache waiter survival & eviction fencing, and Main-thread-free PortraitCache.peek()
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PerfSubsystemsRegressionTest {

    private open class FakeApi(
        override val accountId: String = "fictional-reg",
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

    private class FakeKeyStore : AutoCloseable {
        val keys = ConcurrentHashMap<String, SecretKey>()
        private val provider = object : Provider("AndroidKeyStore", 1.0, "Fictional KeyStore") {
            init {
                activeRef.set(this@FakeKeyStore)
                put("KeyStore.AndroidKeyStore", Spi::class.java.name)
                put("KeyGenerator.AES", GenSpi::class.java.name)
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
        companion object { val activeRef = AtomicReference<FakeKeyStore?>(null) }
        class Spi : KeyStoreSpi() {
            private val host get() = requireNotNull(activeRef.get())
            override fun engineGetKey(alias: String, password: CharArray?): Key? = host.keys[alias]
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
        class GenSpi : KeyGeneratorSpi() {
            private var alias = "default"
            override fun engineInit(random: SecureRandom?) {}
            override fun engineInit(params: AlgorithmParameterSpec?, random: SecureRandom?) {
                alias = params?.javaClass?.methods?.firstOrNull { it.name == "getKeystoreAlias" }
                    ?.invoke(params) as? String ?: "default"
            }
            override fun engineInit(keysize: Int, random: SecureRandom?) {}
            override fun engineGenerateKey(): SecretKey {
                val raw = ByteArray(32) { (it * 5 + alias.hashCode()).toByte() }
                return SecretKeySpec(raw, "AES").also { requireNotNull(activeRef.get()).keys[alias] = it }
            }
        }
    }

    private fun samplePngDataUrl(color: Int = Color.GREEN, size: Int = 64): String {
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(color)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return "data:image/png;base64," + Base64.getEncoder().encodeToString(out.toByteArray())
    }

    // -----------------------------------------------------------------------------------------
    // Defect 1: PhoneServiceModel.monitor() wakeup paths (accessFlow, notifyAccessChanged, safety cap, close)
    // -----------------------------------------------------------------------------------------

    @Test
    fun defect1_phoneMonitorAccessFlowSuspendsAndWakesImmediatelyAndClosesCleanly() = runTest {
        val owner = CallOwner("reg-phone-flow", "ivy", "chat-1", demo = true)
        val flow = MutableStateFlow<PhoneAccess?>(PhoneAccess(owner, writable = true, foreground = true))
        val accessChecks = AtomicInteger(0)
        val model = PhoneServiceModel(
            accountId = owner.account,
            demo = true,
            vault = null,
            access = {
                accessChecks.incrementAndGet()
                flow.value
            },
            accessFlow = flow,
        )
        val review = model.prepareCall(owner, studioProposal)
        model.placeCall(owner, review.token)
        assertEquals("ringing", model.view(owner)?.active?.call?.state)

        flow.value = PhoneAccess(owner, writable = true, foreground = false)
        accessChecks.set(0)
        val monitorJob = launch { model.monitor() }
        advanceTimeBy(60_000L)
        runCurrent()
        assertEquals("Expected <= 1 access() check while suspended on accessFlow", 1, accessChecks.get())
        assertEquals("ringing", model.view(owner)?.active?.call?.state)

        // Transition foreground false -> true via StateFlow: must wake immediately and poll
        flow.value = PhoneAccess(owner, writable = true, foreground = true)
        val deadline = System.nanoTime() + 2_000_000_000L
        while (System.nanoTime() < deadline && model.view(owner)?.active?.call?.state == "ringing") {
            runCurrent()
            Thread.sleep(10)
        }
        val live = model.view(owner)?.active?.call
        assertNotNull(live)
        assertTrue("Expected monitor() to poll on foreground=true, got state=${live!!.state} q=${live.question}",
            live.state != "ringing" || live.question != null)

        // Park back on accessFlow, then verify close() wakes combine(accessFlow, _accessSignal) cleanly
        flow.value = PhoneAccess(owner, writable = true, foreground = false)
        advanceTimeBy(3_000L)
        runCurrent()
        model.close()
        runCurrent()
        assertTrue("Expected close() to exit monitor() even while parked on accessFlow", monitorJob.isCompleted)
    }

    @Test
    fun defect1_phoneMonitorWithoutAccessFlowWakesOnNotifyAndSafetyCap() = runTest {
        // Case A: immediate wakeup on notifyAccessChanged()
        val ownerA = CallOwner("reg-phone-notify", "ivy", "chat-1", demo = true)
        var fgA = true
        val modelA = PhoneServiceModel(
            accountId = ownerA.account,
            demo = true,
            vault = null,
            access = { PhoneAccess(ownerA, writable = true, foreground = fgA) },
        )
        val reviewA = modelA.prepareCall(ownerA, studioProposal)
        modelA.placeCall(ownerA, reviewA.token)
        fgA = false
        val jobA = launch { modelA.monitor() }
        advanceTimeBy(10_000L)
        runCurrent()
        assertEquals("ringing", modelA.view(ownerA)?.active?.call?.state)

        fgA = true
        modelA.notifyAccessChanged()
        val deadlineA = System.nanoTime() + 2_000_000_000L
        while (System.nanoTime() < deadlineA && modelA.view(ownerA)?.active?.call?.state == "ringing") {
            runCurrent()
            Thread.sleep(10)
        }
        val wokeA = modelA.view(ownerA)?.active?.call
        jobA.cancel()
        modelA.close()
        assertTrue("Expected immediate wakeup via notifyAccessChanged()", wokeA != null && (wokeA.state != "ringing" || wokeA.question != null))

        // Case B: safety cap prevents permanent deadlock even if no composable calls notifyAccessChanged()
        val ownerB = CallOwner("reg-phone-cap", "ivy", "chat-1", demo = true)
        var fgB = true
        val modelB = PhoneServiceModel(
            accountId = ownerB.account,
            demo = true,
            vault = null,
            access = { PhoneAccess(ownerB, writable = true, foreground = fgB) },
        )
        val reviewB = modelB.prepareCall(ownerB, studioProposal)
        modelB.placeCall(ownerB, reviewB.token)
        fgB = false
        val jobB = launch { modelB.monitor() }
        advanceTimeBy(10_000L)
        runCurrent()
        fgB = true // focus restored with no notifyAccessChanged() call
        advanceTimeBy(31_000L)
        val deadlineB = System.nanoTime() + 2_000_000_000L
        while (System.nanoTime() < deadlineB && modelB.view(ownerB)?.active?.call?.state == "ringing") {
            runCurrent()
            Thread.sleep(10)
        }
        val wokeB = modelB.view(ownerB)?.active?.call
        jobB.cancel()
        modelB.close()
        assertTrue("Expected 30s safety cap to prevent permanent deadlock", wokeB != null && (wokeB.state != "ringing" || wokeB.question != null))
    }

    // -----------------------------------------------------------------------------------------
    // Defect 2a & 2b: GatewayProjects restoreDirectory on cache hit + SessionProjects non-blocking cache hit
    // -----------------------------------------------------------------------------------------

    @Test
    fun defect2a_gatewayProjectsCacheHitPreservesDirectoryIndexAndHiddenKeys() = runBlocking {
        val acct = "reg-2a-${System.nanoTime()}"
        val projectsJson = JSONArray()
            .put(JSONObject().put("id", "p-parent").put("name", "Parent").put(
                "folders", JSONArray().put(JSONObject().put("path", "/work/studio").put("is_primary", true))
            ).put("previewSessions", JSONArray()
                .put(JSONObject().put("id", "secret-1").put("title", "Hidden Chat").put("cwd", "/work/studio").put("hidden", true))
            ))
            .put(JSONObject().put("id", "p-child").put("name", "Child").put(
                "folders", JSONArray().put(JSONObject().put("path", "/work/studio/sub").put("is_primary", true))
            ))
        val api = object : FakeApi(accountId = acct) {
            override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                "projects.list", "projects.tree" -> JSONObject().put("projects", projectsJson)
                "projects.project_sessions" -> JSONObject().put(
                    "project",
                    JSONObject().put("id", "p-parent").put("previewSessions", JSONArray()
                        .put(JSONObject().put("id", "visible-1").put("title", "Parent Active").put("cwd", "/work/studio"))
                        .put(JSONObject().put("id", "secret-1").put("title", "Hidden Chat").put("cwd", "/work/studio"))
                    ),
                )
                else -> JSONObject()
            }
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject {
                if ("archived=only" in path) {
                    return JSONObject().put("sessions", JSONArray()
                        .put(JSONObject().put("id", "parent-arch").put("title", "Parent Archived").put("cwd", "/work/studio"))
                        .put(JSONObject().put("id", "child-arch").put("title", "Child Archived").put("cwd", "/work/studio/sub"))
                    )
                }
                return JSONObject().put("sessions", JSONArray())
            }
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            // First read populates ProjectDirectoryCache
            val state1 = ProjectsState(projectSource(api), scope, mutableStateOf(null))
            state1.read()

            // Fresh GatewayProjects hits cache -> must restore directoryIndex and hiddenKeys
            val freshSource = projectSource(api)
            val state2 = ProjectsState(freshSource, scope, mutableStateOf(null))
            state2.read()
            val parent = state2.directory!!.projects.first { it.id == "p-parent" }
            val page = freshSource.chats(parent)
            val ids = page.chats.map { it.id }.toSet()
            assertTrue("Expected parent active & parent archived chats, got $ids", "visible-1" in ids && "parent-arch" in ids)
            assertTrue("Hidden chat must remain filtered after cache hit, got $ids", "secret-1" !in ids)
            assertTrue("Nested sibling archived chat must NOT leak into parent after cache hit, got $ids", "child-arch" !in ids)
        } finally {
            scope.cancel()
            ProjectDirectoryCache.invalidate(acct)
        }
    }

    @Test
    fun defect2b_sessionProjectsCacheHitIsNonBlockingAndFailsWithProjectFailure() = runBlocking {
        val acct = "reg-2b-${System.nanoTime()}"
        val defaultProj = Project(
            "p-def", "Shared", "default", "/work/shared",
            folders = listOf(ProjectFolder("/work/shared", primary = true)),
            chats = listOf(ProjectChat("c-def", "default", "Default Chat", cwd = "/work/shared")),
            count = 1,
        )
        val ivyProj = Project(
            "p-ivy", "Shared", "ivy", "/work/shared",
            folders = listOf(ProjectFolder("/work/shared", primary = true)),
            chats = listOf(ProjectChat("c-ivy", "ivy", "Ivy Chat", cwd = "/work/shared")),
            count = 1,
        )
        val ivyArchived = ProjectChat("c-ivy-arch", "ivy", "Ivy Archived", cwd = "/work/shared", archived = true)
        fun stubSource(row: Project, restoredCapture: AtomicReference<ProjectDirectory?> = AtomicReference()): ProjectSource =
            object : ProjectSource by DemoProjects(row.profile) {
                override val accountId: String = acct
                override val profile: String = row.profile
                override fun restoreDirectory(directory: ProjectDirectory) { restoredCapture.set(directory) }
                override suspend fun directory(includeRecents: Boolean) = ProjectDirectory(listOf(row))
                override suspend fun chats(project: Project, previous: com.hqbot.android.projects.ChatPage?) =
                    com.hqbot.android.projects.ChatPage(
                        if (row.profile == "ivy") listOf(row.chats.single(), ivyArchived) else row.chats
                    )
            }
        val roster = ProjectRoster(listOf(defaultProj.chats.single(), ivyProj.chats.single()), emptySet(), setOf("default", "ivy"))
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            // Seed cache via first SessionProjects
            val sp1 = SessionProjects(stubSource(defaultProj), { roster }) { owner ->
                if (owner == "ivy") stubSource(ivyProj) else error("unknown $owner")
            }.apply { cacheScope = "session" }
            val state1 = ProjectsState(sp1, scope, mutableStateOf(null))
            state1.read()

            // Second SessionProjects hits cache while peer resolve is gated -> must paint directory immediately!
            val peerGate = CompletableDeferred<Unit>()
            val restoredIvyDir = AtomicReference<ProjectDirectory?>()
            val sp2 = SessionProjects(stubSource(defaultProj), { roster }) { owner ->
                peerGate.await()
                if (owner == "ivy") stubSource(ivyProj, restoredIvyDir) else error("unknown $owner")
            }.apply { cacheScope = "session" }
            val state2 = ProjectsState(sp2, scope, mutableStateOf(null))
            withTimeout(1_000L) { state2.read() }
            assertNotNull("Expected instant cache-hit paint without waiting on peer WS handshake", state2.directory)
            peerGate.complete(Unit)

            // Lazy chats() must resolve ivy and pass ivy's own project row (selection=ivyProj.selection) to restoreDirectory()
            val shared = state2.directory!!.projects.single()
            val chatsPage = sp2.chats(shared)
            assertTrue(chatsPage.chats.any { it.id == "c-ivy-arch" })
            assertEquals(ivyProj.selection, restoredIvyDir.get()?.projects?.singleOrNull()?.selection)

            // Third SessionProjects whose peer resolve fails -> chats() throws ProjectFailure, NOT NoSuchElementException
            val sp3 = SessionProjects(stubSource(defaultProj), { roster }) {
                throw IllegalStateException("peer gateway offline")
            }.apply { cacheScope = "session" }
            val state3 = ProjectsState(sp3, scope, mutableStateOf(null))
            state3.read()
            val failure = runCatching { sp3.chats(state3.directory!!.projects.single()) }.exceptionOrNull()
            assertTrue("Expected ProjectFailure on unavailable peer, got $failure", failure is ProjectFailure)
        } finally {
            scope.cancel()
            ProjectDirectoryCache.invalidate(acct)
        }
    }

    // -----------------------------------------------------------------------------------------
    // Defect 3a & 3b: ArtifactIndexStore generation fencing & chatFiles() messageCount > total clamp
    // -----------------------------------------------------------------------------------------

    @Test
    fun defect3a_artifactIndexStoreGenerationFencesInFlightForceScan() = runBlocking {
        val acct = "reg-3a-${System.nanoTime()}"
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val slowApi = object : FakeApi(accountId = acct, profile = "Studio", profiles = listOf("Studio")) {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
                when {
                    path.startsWith("/api/profiles/sessions") -> JSONObject().put("sessions", JSONArray().put(
                        JSONObject().put("session_id", "chat-0").put("last_active", 1_730_000_000L)
                            .put("message_count", 10).put("title", "Notes").put("cwd", "/Studio")
                    ))
                    "/messages?" in path -> {
                        entered.complete(Unit)
                        release.await()
                        JSONObject()
                            .put("messages", JSONArray().put(
                                JSONObject().put("id", "m1").put("role", "assistant").put("content", "MEDIA:/Studio/spec.md")
                            ))
                            .put("pagination", JSONObject().put("limit", 100).put("total", 1).put("has_more", false))
                    }
                    else -> JSONObject()
                }
        }
        val scan = async {
            ArtifactIndex(LibraryClient(slowApi)).load(listOf("Studio"), force = true)
        }
        entered.await()
        // Account switch while force=true scan is in-flight for a never-before-cached account
        ArtifactIndexStore.clearExcept("other-account", demo = false)
        release.complete(Unit)
        scan.await()
        val cached = ArtifactIndexStore.get(ArtifactIndexStore.AccountKey(acct, false), "Studio\u001fchat-0")
        assertNull("In-flight force=true scan must NOT poison cache after clearExcept()", cached)
    }

    @Test
    fun defect3b_libraryClientClampsOffsetWhenMessageCountExceedsTotal() = runBlocking {
        val acct = "reg-3b-${System.nanoTime()}"
        val msgCalls = AtomicInteger(0)
        val api = object : FakeApi(accountId = acct, profile = "Studio", profiles = listOf("Studio")) {
            override suspend fun request(path: String, method: String, body: JSONObject?, profile: String): JSONObject =
                when {
                    path.startsWith("/api/profiles/sessions") -> JSONObject().put("sessions", JSONArray().put(
                        JSONObject().put("session_id", "chat-clamped").put("last_active", 1_730_000_000L)
                            .put("message_count", 1500) // stale oversized metadata count
                            .put("title", "Trimmed Chat").put("cwd", "/Studio")
                    ))
                    "/messages?" in path -> {
                        msgCalls.incrementAndGet()
                        val offset = Regex("offset=(\\d+)").find(path)?.groupValues?.get(1)?.toInt() ?: 0
                        if (offset >= 40) {
                            JSONObject()
                                .put("messages", JSONArray())
                                .put("pagination", JSONObject().put("limit", 100).put("total", 40).put("has_more", false))
                        } else {
                            JSONObject()
                                .put("messages", JSONArray().put(
                                    JSONObject().put("id", "m-0").put("role", "assistant")
                                        .put("content", "MEDIA:/Studio/real-spec.md")
                                ))
                                .put("pagination", JSONObject().put("limit", 100).put("total", 40).put("has_more", false))
                        }
                    }
                    else -> JSONObject()
                }
        }
        try {
            val shelf = ArtifactIndex(LibraryClient(api)).load(listOf("Studio"))
            assertEquals(2, msgCalls.get())
            assertTrue("Expected clamped retry to recover real-spec.md", shelf.artifacts.any { it.file.name == "real-spec.md" })
        } finally {
            ArtifactIndexStore.clearAccount(acct)
        }
    }

    // -----------------------------------------------------------------------------------------
    // Defect 4a, 4b, 4c, 4d: GatewayRoomsCache.bookMeta, 5-cache cleanup, BackdropCache, PortraitCache
    // -----------------------------------------------------------------------------------------

    @Test
    fun defect4a_gatewayRoomsCacheInvalidateClearsBookMetaAfterForget() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val acct = "reg-4a-${System.nanoTime()}"
        FakeKeyStore().use {
            val files = GroupFiles(context, acct)
            files.write("room-1", RoomBook(pinned = 999L, hidden = true))
            val mirror = JSONObject()
                .put("version", 3)
                .put("deleted", JSONObject())
                .put("rooms", JSONObject().put(
                    "id:room-1",
                    JSONObject().put("name", "Sync").put("roomId", "room-1").put("revision", 1)
                        .put("updated", 12345L)
                        .put("members", JSONArray().put(JSONObject().put("name", "default")).put(JSONObject().put("name", "ivy")))
                        .put("log", JSONArray()),
                ))
            val api = object : FakeApi(accountId = acct, profile = "default", profiles = listOf("default", "ivy")) {
                override suspend fun rpc(method: String, params: JSONObject): JSONObject = when (method) {
                    "profiles.list" -> JSONObject().put("profiles", JSONArray()
                        .put(JSONObject().put("name", "default").put("ui_meta", JSONObject().put(GROUP_META, mirror)))
                        .put(JSONObject().put("name", "ivy").put("ui_meta", JSONObject())))
                    "runtime.describe" -> JSONObject().put("methods", JSONArray())
                    else -> JSONObject()
                }
            }
            visibleGatewayRooms(api, context, { true }, null)
            val writeVer = GroupFiles.writeVersion(acct, "id:room-1")
            // bookMeta populated (verify directly for room key)
            GatewayRoomsCache.putBookMeta(acct, "room-1", GatewayRoomsCache.BookMeta(12345L, writeVer, hidden = true, pinned = 999L))
            assertNotNull(GatewayRoomsCache.cachedBookMeta(acct, "room-1", 12345L, writeVer))

            files.forget()
            assertNull(
                "Expected GatewayRoomsCache.bookMeta to be cleared when GroupFiles.forget() invalidates account",
                GatewayRoomsCache.cachedBookMeta(acct, "room-1", 12345L, 0L),
            )
            assertNull(GatewayRoomsCache.cachedBookMeta(acct, "room-1", 12345L, writeVer))
        }
    }

    @Test
    fun defect4b_backdropCacheOnAccountActiveClearsAllFiveCachesOnSwitchAndSignOut() {
        val acctA = "reg-4b-a-${System.nanoTime()}"
        val acctB = "reg-4b-b-${System.nanoTime()}"
        val bmp = Bitmap.createBitmap(16, 16, Bitmap.Config.ARGB_8888)
        val portraitUrl = samplePngDataUrl(Color.RED, 16)

        fun seed(acct: String) {
            BackdropCache.fullSize.put("full-$acct", bmp)
            PortraitCache.put(portraitUrl, bmp)
            val pKey = ProjectDirectoryCache.Key(acct, "default", "")
            ProjectDirectoryCache.put(pKey, ProjectDirectoryCache.generation(acct), ProjectDirectory(emptyList()), null)
            val aKey = ArtifactIndexStore.AccountKey(acct, false)
            ArtifactIndexStore.put(
                aKey, ArtifactIndexStore.generation(aKey),
                ArtifactIndexStore.Entry(
                    com.hqbot.android.library.ArtifactChat("Studio", "c1", "Chat", 1L, "/Studio", messageCount = 1),
                    emptyList(), deep = false, truncated = false,
                ),
            )
            val rKey = GatewayRoomsCache.Key(acct, "default", false)
            GatewayRoomsCache.put(rKey, GatewayRoomsCache.generation(acct), emptyList(), emptyList())
        }

        // Switch acctA -> acctB must evict ALL 5 caches for acctA
        BackdropCache.onAccountActive(acctA)
        seed(acctA)
        BackdropCache.onAccountActive(acctB)
        assertNull(BackdropCache.fullSize.get("full-$acctA"))
        assertNull(PortraitCache.peek(portraitUrl))
        assertNull(ProjectDirectoryCache.peek(ProjectDirectoryCache.Key(acctA, "default", "")))
        assertNull(ArtifactIndexStore.get(ArtifactIndexStore.AccountKey(acctA, false), "Studio\u001fc1"))
        assertNull(GatewayRoomsCache.peek(GatewayRoomsCache.Key(acctA, "default", false)))

        // Sign-out (accountKey = null) must evict ALL 5 caches for acctB
        seed(acctB)
        BackdropCache.onAccountActive(null)
        assertNull(BackdropCache.fullSize.get("full-$acctB"))
        assertNull(PortraitCache.peek(portraitUrl))
        assertNull(ProjectDirectoryCache.peek(ProjectDirectoryCache.Key(acctB, "default", "")))
        assertNull(ArtifactIndexStore.get(ArtifactIndexStore.AccountKey(acctB, false), "Studio\u001fc1"))
        assertNull(GatewayRoomsCache.peek(GatewayRoomsCache.Key(acctB, "default", false)))
    }

    @Test
    fun defect4c_backdropCacheWaiterSurvivesLeaderCancelAndEvictionFencesStaleWrite() = runBlocking {
        val key = "reg-4c-${System.nanoTime()}"
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val bmp = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
        val loads = AtomicInteger(0)

        val leader = async {
            BackdropCache.getOrLoadFull(key) {
                loads.incrementAndGet()
                started.complete(Unit)
                release.await()
                bmp
            }
        }
        started.await()
        val waiter = async {
            BackdropCache.getOrLoadFull(key) {
                loads.incrementAndGet()
                bmp
            }
        }
        // Let waiter register before cancelling leader
        kotlinx.coroutines.yield()
        leader.cancel()
        release.complete(Unit)
        val result = waiter.await()
        assertSame("Sibling waiter must receive decoded bitmap when leader cancels", bmp, result)
        assertEquals("Singleflight should invoke loader exactly once", 1, loads.get())

        // Verify eviction mid-decode prevents stale bitmap from being inserted into fullSize
        val evictKey = "reg-4c-evict-${System.nanoTime()}"
        val evictStarted = CompletableDeferred<Unit>()
        val evictRelease = CompletableDeferred<Unit>()
        val inFlight = async {
            runCatching {
                BackdropCache.getOrLoadFull(evictKey) {
                    evictStarted.complete(Unit)
                    evictRelease.await()
                    bmp
                }
            }
        }
        evictStarted.await()
        BackdropCache.evictAll()
        evictRelease.complete(Unit)
        inFlight.await()
        assertNull("Evicted flight must not repopulate fullSize", BackdropCache.fullSize.get(evictKey))
    }

    @Test
    fun defect4d_portraitCachePeekSkipsHashingOnMissAndHitsAfterBackgroundDecode() {
        PortraitCache.evictAll()
        val freshUrl = samplePngDataUrl(Color.YELLOW, 32)
        // Main-thread peek on miss must return null AND leave refEntries completely untouched
        assertNull(PortraitCache.peek(freshUrl))
        val refField = PortraitCache::class.java.getDeclaredField("refEntries").apply { isAccessible = true }
        val entriesAfterMiss = (refField.get(PortraitCache) as ArrayDeque<*>).size
        assertEquals("PortraitCache.peek() must not hash or allocate ref entries on cache miss", 0, entriesAfterMiss)

        // Background decode populates cache and ref map; subsequent Main-thread peek hits synchronously
        val decoded = requireNotNull(decodePortrait(freshUrl))
        assertSame(decoded, PortraitCache.peek(freshUrl))
        PortraitCache.evictAll()
    }
}
