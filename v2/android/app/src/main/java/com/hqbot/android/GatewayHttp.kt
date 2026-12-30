package com.hqbot.android

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Cookie
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal val networkClient by lazy {
    OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS).pingInterval(25, TimeUnit.SECONDS).build()
}

private val cronTriggerPath = Regex(".*/api/cron/jobs/[a-zA-Z0-9_.-]{1,150}/trigger")
private val providerName = Regex("[A-Za-z0-9._-]{1,128}")
private val profileName = Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
private val unsafePath = Regex("""(?i)(?:^|/)\.{1,2}(?:/|$)|%(?:2e|2f|5c|00)|[\\#\x00-\x1f\x7f]""")
private val cookieName = Regex("""(?:__Host-|__Secure-)?hermes_session_(?:at|rt|provider)(?:_[\w-]+)?|session|hermes_session""")
internal const val GATEWAY_UPDATE_NEEDED = "Update this Hermes gateway to enable sign-in, then try again."
private val jsonType = "application/json; charset=utf-8".toMediaType()

internal fun gatewayAddress(address: String, claw: Boolean = false): String {
    val invalid = GatewayError("Enter a secure gateway address without a username, password, query or fragment.")
    val raw = address.trim().let { if (claw) it.replaceFirst(Regex("(?i)^wss://"), "https://") else it }
        .replaceFirst(Regex("(?i)^https://"), "")
    if (raw.isBlank() || raw.length > 2048 || raw.startsWith('/') || "://" in raw ||
        raw.any { it.isWhitespace() || it in "@?" } || unsafePath.containsMatchIn(raw) ||
        raw.substringBefore('/').endsWith(':')) throw invalid
    val url = ("https://" + raw).toHttpUrlOrNull() ?: throw invalid
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.port == 0) throw invalid
    if (claw) {
        val normalized = "wss://" + url.toString().removePrefix("https://")
        return if (url.encodedPath == "/") normalized.trimEnd('/') else normalized
    }
    return url.toString().trimEnd('/').removeSuffix("/api/status")
}

internal fun endpoint(base: String, path: String, profile: String? = null): HttpUrl {
    val route = path.substringBefore('?')
    if (!route.startsWith("/") || route.startsWith("//") || unsafePath.containsMatchIn(route) ||
        path.any { it in "#\\\r\n" }) throw GatewayError("Invalid gateway path.")
    val url = (base + path).toHttpUrlOrNull() ?: throw GatewayError()
    if (!url.toString().startsWith("$base/")) throw GatewayError()
    if (profile == null) return url
    if (!profileName.matches(profile)) throw GatewayError("Choose a valid Bot.")
    return url.newBuilder().setQueryParameter("profile", profile).build()
}

internal fun Request.Builder.access(auth: JSONObject): Request.Builder = apply {
    val client = auth.text("accessClient")
    val secret = auth.text("accessSecret")
    if (client.isNotEmpty() || secret.isNotEmpty()) {
        if (!client.matches(Regex("[!-~]{1,512}")) || !secret.matches(Regex("[!-~]{1,8192}")))
            throw GatewayError("Enter both Cloudflare Access fields.")
        header("CF-Access-Client-Id", client)
        header("CF-Access-Client-Secret", secret)
    }
}

private class Reply(val status: Int, val headers: Headers, val bytes: ByteArray) {
    // A gateway's redirect is evidence for the form, never an address for a follow-up request.
    fun checkAccess(base: String, access: JSONObject): Reply {
        if (status in 200..299) return this
        val destination = if (status in 300..399)
            headers["Location"]?.let { base.toHttpUrlOrNull()?.resolve(it) } else null
        val challenge = destination?.host?.endsWith(".cloudflareaccess.com") == true ||
            destination?.encodedPath?.contains("/cdn-cgi/access/", ignoreCase = true) == true ||
            (status == 401 || status == 403) && (headers["cf-mitigated"] != null ||
                headers["cf-ray"] != null && headers["Content-Type"]?.startsWith("text/html", true) == true)
        if (challenge) throw GatewayError(
            if (access.text("accessClient").isBlank()) "Cloudflare Access protects this gateway. Enter its service token."
            else "Cloudflare Access declined this service token. Check both fields and access to this gateway.",
            status, accessAddress = base
        )
        return this
    }

    fun checked(): Reply {
        if (status == 409 && bytes.size <= 65536 && bytes.toString(Charsets.UTF_8).contains("Exclusive maintenance refused"))
            throw GatewayError("This gateway needs a maintenance window for that change.", status, maintenanceRefused = true)
        if (status !in 200..299) throw statusError(status)
        return this
    }
    suspend fun json(): JSONObject {
        val ok = checked()
        if (ok.status == 204 || bytes.isEmpty()) return JSONObject()
        return withContext(Dispatchers.Default) { parseObject(bytes.toString(Charsets.UTF_8)) }
    }
    fun cookies(base: String, old: JSONObject = JSONObject()): JSONObject {
        val next = old.copyObject()
        for (cookie in Cookie.parseAll(base.toHttpUrl(), headers)) {
            if (!cookie.hostOnly || !cookieName.matches(cookie.name) ||
                !cookie.matches(endpoint(base, "/api/auth/me"))) continue
            if (cookie.expiresAt <= System.currentTimeMillis() || cookie.value.isEmpty()) next.remove(cookie.name)
            else if (cookie.value.length <= 8192 && cookie.value.none { it in ";\r\n," }) next.put(cookie.name, cookie.value)
        }
        if (next.length() !in 1..12) throw GatewayError("The gateway didn’t return a usable sign-in. Try signing in again.", 401)
        return next
    }
}

private suspend fun OkHttpClient.executeOnce(request: Request, limit: Long = 1_048_576,
                                             sink: ((ByteArray, Int) -> Unit)? = null): Reply =
    suspendCancellableCoroutine { continuation ->
        val call = newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                continuation.resumeWithException(if (e is GatewayError) e else GatewayError(e.notice()))
            }

            override fun onResponse(call: Call, response: Response) {
                val answer = try {
                    response.use {
                        val body = it.body
                        val bytes = if (body == null || !it.isSuccessful) byteArrayOf() else {
                            if (body.contentLength() > limit) throw GatewayError("The gateway response is too large.", 413)
                            if (sink == null) {
                                if (body.source().request(limit + 1))
                                    throw GatewayError("The gateway response is too large.", 413)
                                body.bytes()
                            } else {
                                if (it.code != 200) throw GatewayError("The gateway didn’t provide the complete file.")
                                val input = body.byteStream()
                                val buffer = ByteArray(64 * 1024)
                                var count = 0L
                                while (continuation.isActive) {
                                    val n = input.read(buffer)
                                    if (n < 0) break
                                    if (n == 0) throw GatewayError("The download stalled.")
                                    count += n
                                    if (count > limit) throw GatewayError("The file exceeds the attachment limit.", 413)
                                    sink(buffer, n)
                                }
                                if (count == 0L || body.contentLength() >= 0 && count != body.contentLength())
                                    throw GatewayError("The gateway didn’t provide the complete file.")
                                byteArrayOf()
                            }
                        }
                        Reply(it.code, it.headers, bytes)
                    }
                } catch (e: Exception) {
                    continuation.resumeWithException(if (e is GatewayError) e else GatewayError(e.notice()))
                    return
                }
                continuation.resume(answer)
            }
        })
    }

private fun JSONObject.body() = toString().toRequestBody(jsonType)

internal data class SignInWays(val base: String, val password: String?, val browser: String?, val version: String)

internal class GatewayLogin(private val client: OkHttpClient = networkClient) {
    private suspend fun call(base: String, access: JSONObject, path: String, body: JSONObject? = null): Reply {
        val request = Request.Builder().url(endpoint(base, path)).access(access)
            .header("Accept", "application/json").apply { if (body != null) post(body.body()) }.build()
        return client.executeOnce(request).checkAccess(base, access)
    }

    /** A hosted dashboard is always a separate native Nous login, even if another browser is signed in. */
    suspend fun cloud(address: String, launch: (String) -> Unit): JSONObject {
        val base = com.hqbot.android.cloud.dashboard(address)?.takeIf { it == address } ?: throw GatewayError()
        val status = call(base, JSONObject(), "/api/status").json()
        if (status.opt("auth_required") !is Boolean || "nous" !in status.namesOf("auth_providers") ||
            "native_pkce" !in status.namesOf("auth_flows")) throw GatewayError("This agent does not offer Nous sign-in.")
        val (code, verifier) = browserCode(base, "nous", launch)
        val grant = obj("code" to code, "code_verifier" to verifier)
        val credentials = exchange(base, JSONObject(), "nous", grant)
        return verify(base, credentials, "", requireUser = true)
    }

    suspend fun inspect(address: String, access: JSONObject): SignInWays {
        val tunnel = client.socketFactory as? SshTunnel
        val base = if (tunnel != null && address == tunnel.target.base) address else gatewayAddress(address)
        val status = call(base, access, "/api/status").json()
        if (!status.has("auth_required")) throw GatewayError("This address didn’t return a Hermes sign-in page.")
        val native = "native_pkce" in status.namesOf("auth_flows")
        val names = status.namesOf("auth_providers")
        val ways = if (native && names == listOf("nous")) emptyList() else
            call(base, access, "/api/auth/providers").let { response ->
                if (response.status == 404)
                    throw GatewayError(GATEWAY_UPDATE_NEEDED, 404)
                response.json().rows("providers").filter { providerName.matches(it.text("name")) }
            }
        val password = ways.firstOrNull { it.optBoolean("supports_password") }?.text("name")
        val browser = when {
            !native -> null
            "nous" in names -> "nous"
            else -> ways.firstOrNull { !it.optBoolean("supports_password") && it.text("name") in names }?.text("name")
        }
        if (password == null && browser == null) throw GatewayError("This gateway needs a supported sign-in provider.")
        return SignInWays(base, password, browser, status.text("version").take(48))
    }

    suspend fun password(ways: SignInWays, access: JSONObject, username: String, password: String): JSONObject {
        val provider = ways.password ?: throw GatewayError()
        if (username.trim().length !in 1..512 || password.length !in 1..8192) throw GatewayError("Enter your username and password.")
        val response = call(ways.base, access, "/auth/password-login", obj(
            "provider" to provider, "username" to username.trim(), "password" to password
        ))
        if (response.status in listOf(400, 401, 403) || !response.json().optBoolean("ok", true))
            throw GatewayError("Check the username and password and try again.")
        val credentials = access.copyObject().put("cookies", response.cookies(ways.base)).put("provider", provider)
        return verify(ways.base, credentials, username.trim())
    }

    suspend fun browser(ways: SignInWays, access: JSONObject, launch: (String) -> Unit): JSONObject {
        val provider = ways.browser ?: throw GatewayError()
        val (code, verifier) = browserCode(ways.base, provider, launch)
        val credentials = exchange(ways.base, access, provider, obj("code" to code, "code_verifier" to verifier))
        return verify(ways.base, credentials, "")
    }

    suspend fun exchange(base: String, access: JSONObject, provider: String, grant: JSONObject): JSONObject {
        val refreshing = grant.has("refresh_token")
        val path = if (refreshing) "/auth/native/refresh" else "/auth/native/token"
        var result = call(base, access, path, grant)
        if (refreshing && result.status == 503 && result.headers["Retry-After"]?.toLongOrNull() in 0L..10L) {
            delay(result.headers["Retry-After"]!!.toLong() * 1000)
            result = call(base, access, path, grant)
        }
        val body = result.json()
        if (body.text("provider") != provider || body.text("user_id").isEmpty() ||
            !body.text("access_token").matches(Regex("[!-~]{1,65536}")) ||
            !body.text("refresh_token").matches(Regex("[!-~]{1,65536}"))) throw GatewayError("Couldn’t verify the gateway sign-in.")
        return obj(
            "provider" to provider, "user" to body.text("user_id"), "token" to body.text("access_token"),
            "refresh" to body.text("refresh_token"), "expires" to body.optLong("expires_at"),
            "accessClient" to access.text("accessClient"), "accessSecret" to access.text("accessSecret")
        )
    }

    suspend fun loopback(base: String): JSONObject? {
        val token = client.loopbackToken(base) ?: return null
        return verify(base, obj("provider" to "loopback", "token" to token), "local")
    }

    private suspend fun verify(base: String, credentials: JSONObject, fallback: String, requireUser: Boolean = false): JSONObject {
        val http = GatewayHttp(base, credentials, client) {}
        val me = http.request("/api/auth/me")
        val known = me.text("user_id", "id")
        if (requireUser && known.isEmpty()) throw GatewayError("Couldn’t verify the signed-in account.")
        val user = known.ifBlank { credentials.text("user").ifBlank { fallback } }
        if (user.isBlank() || (credentials.has("user") && user != credentials.text("user")) ||
            (me.text("provider").isNotEmpty() && me.text("provider") != credentials.text("provider")))
            throw GatewayError("The gateway returned a different account.")
        return http.current().put("user", user).apply {
            if (has("cookies") && fallback.isNotEmpty()) put("loginName", gatewayLabel(fallback))
        }
    }
}

/** Only an already authenticated, host-key-checked SSH connection may use Hermes's local dashboard sign-in. */
private suspend fun OkHttpClient.loopbackToken(base: String): String? {
    val tunnel = socketFactory as? SshTunnel ?: throw statusError(401)
    if (base != tunnel.target.base) throw statusError(401)
    val reply = executeOnce(Request.Builder().url(endpoint(base, "/")).header("Accept", "text/html").build(), 4L shl 20)
    if (reply.status == 401 || reply.status in 300..399) return null
    val page = reply.checked().bytes.toString(Charsets.UTF_8)
    return Regex("""__HERMES_SESSION_TOKEN__\s*=\s*"([A-Za-z0-9_\-.~+/=]{8,512})"""").find(page)?.groupValues?.get(1)
}

internal suspend fun signIntoDashboard(signIn: SshSignIn, user: String, password: String): JSONObject {
    val ssh = SshTunnel(signIn)
    try {
        val login = GatewayLogin(ssh.client)
        val base = signIn.target.base
        val credentials = login.loopback(base) ?: run {
            val ways = login.inspect(base, JSONObject())
            if (ways.password == null) throw GatewayError("This dashboard requires browser sign-in. Use its HTTPS address to connect.")
            if (user.isBlank() || password.isEmpty()) throw GatewayError("SSH is connected. Sign in to the Hermes dashboard below.", 428)
            login.password(ways, JSONObject(), user, password)
        }
        if (credentials.text("provider") == "loopback") credentials.remove("token")
        return credentials.put("ssh", signIn.json())
    } finally { kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable + kotlinx.coroutines.Dispatchers.IO) { ssh.close() } }
}

/** One instance per account. Serialize rotating cookies and renew a bearer once across Bot connections. */
internal class GatewayHttp(
    val base: String, credentials: JSONObject, val client: OkHttpClient = networkClient,
    val readOnly: Boolean = false,
    private val onRotate: suspend (JSONObject) -> Unit
) {
    // Shared by all Bot sockets on this account. A new replay epoch may advertise a repaired route.
    @Volatile internal var refusedHistoryEpoch: String? = null
    @Volatile internal var gatewayVersion: String? = null
        private set
    private val mutex = Mutex()
    private var cookieGen = 0L
    @Volatile private var auth = credentials.copyObject()
    @Volatile private var retired = false
    fun current() = auth.copyObject()
    fun retire() {
        retired = true
        val ssh = client.socketFactory as? SshTunnel ?: return
        kotlin.concurrent.thread(isDaemon = true, name = "HQ SSH close") { ssh.close() }
    }
    internal fun ensureActive() = guard()
    private fun guard() { if (retired) throw CancellationException("Gateway changed") }

    private suspend fun renew(old: JSONObject) {
        guard()
        if (old !== auth) return
        val provider = old.text("provider")
        if (provider == "loopback" && client.socketFactory is SshTunnel) {
            val token = client.loopbackToken(base) ?: throw statusError(401)
            guard()
            auth = old.copyObject().put("token", token)
            return
        }
        val next = GatewayLogin(client).exchange(base, old, provider,
            obj("provider" to provider, "refresh_token" to old.text("refresh")))
        guard()
        if (next.text("user") != old.text("user")) throw statusError(401)
        onRotate(next)
        auth = next
    }

    private suspend fun fetch(url: HttpUrl, method: String, body: RequestBody?, limit: Long,
                              connectionTicket: Boolean = false, sink: ((ByteArray, Int) -> Unit)? = null): Reply {
        if (readOnly && !(method == "GET" && body == null || connectionTicket && method == "POST" && body == null &&
            url == endpoint(base, "/api/auth/ws-ticket"))) readOnlyError()
        suspend fun perform(sent: JSONObject): Reply {
            guard()
            val request = Request.Builder().url(url).access(sent).header("Accept", "*/*")
                .method(method, body ?: if (method in setOf("POST", "PUT", "PATCH")) JSONObject().body() else null)
            if (sent.has("cookies")) {
                val jar = sent.child("cookies")
                request.header("Cookie", jar.keys().asSequence().joinToString("; ") { it + "=" + jar.getString(it) })
            } else {
                if (sent.text("token").isEmpty()) throw statusError(401)
                request.header("Authorization", "Bearer " + sent.text("token"))
            }
            // Hermes can hold the single trigger request until the run finishes.
            val once = if (method == "POST" && url.encodedPath.matches(cronTriggerPath))
                client.newBuilder().readTimeout(120, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS).build()
            else client
            val reply = once.executeOnce(request.build(), limit, sink)
            guard()
            return reply.checkAccess(base, sent)
        }
        suspend fun mergeCookies(reply: Reply, expectedGen: Long) {
            if (reply.headers.values("Set-Cookie").isEmpty()) return
            mutex.withLock {
                guard()
                if (cookieGen > expectedGen) return
                val rotated = auth.copyObject().put("cookies", reply.cookies(base, auth.child("cookies")))
                onRotate(rotated)
                auth = rotated
                cookieGen++
            }
        }
        if (auth.has("cookies")) {
            val (sentGen, sent) = mutex.withLock { cookieGen to auth }
            val first = perform(sent)
            if (first.status == 401) {
                val (latestGen, latestAuth) = mutex.withLock { cookieGen to auth }
                if (latestGen > sentGen && (method == "GET" || connectionTicket)) {
                    val retried = perform(latestAuth).checked()
                    mergeCookies(retried, latestGen)
                    return retried
                }
            }
            val ok = first.checked()
            mergeCookies(ok, sentGen)
            return ok
        }
        val sent = mutex.withLock {
            val expires = auth.optLong("expires")
            if ((expires > 0 && expires <= System.currentTimeMillis() / 1000 + 20) ||
                (auth.text("provider") == "loopback" && auth.text("token").isEmpty() && client.socketFactory is SshTunnel)) renew(auth)
            auth
        }
        val result = perform(sent)
        if (result.status != 401 || !(sent.has("refresh") ||
                sent.text("provider") == "loopback" && client.socketFactory is SshTunnel)) return result.checked()
        mutex.withLock { renew(sent) }
        // Renew for the next operation, but never replay a reviewed change or an upload.
        if (method != "GET" && !connectionTicket) return result.checked()
        return perform(auth).checked()
    }

    suspend fun request(path: String, method: String = "GET", body: JSONObject? = null, profile: String? = null): JSONObject =
        fetch(endpoint(base, path, profile), method, body?.body(), 12L * 1024 * 1024).json().also {
            if (path == "/api/status" && method == "GET") {
                gatewayVersion = com.hqbot.android.maintenance.GatewayHealth.versionOf(it)
            }
        }

    suspend fun download(path: String, profile: String, limit: Int = 25 * 1024 * 1024): ByteArray {
        require(limit in 1..25 * 1024 * 1024)
        return fetch(endpoint(base, path, profile), "GET", null, limit.toLong()).bytes
    }

    suspend fun saveAttachment(thread: ThreadRef, media: ChatMedia, limit: Int, output: java.io.OutputStream) {
        val path = media.endpoint(thread)
        val reply = fetch(endpoint(base, path, thread.profile), "GET", null,
            limit.coerceIn(1, MAX_FILE_MB * FILE_MB).toLong()) { bytes, count ->
            guard()
            output.write(bytes, 0, count)
        }
        if (reply.status != 200) throw GatewayError("The gateway didn’t provide the complete file.")
    }

    suspend fun upload(path: String, name: String, bytes: ByteArray, profile: String, fields: Map<String, String> = emptyMap()): JSONObject {
        if (bytes.size > 25 * 1024 * 1024) throw GatewayError("Choose a file smaller than 25 MB.")
        val safeName = name.substringAfterLast('/').substringAfterLast('\\').filterNot { it.isISOControl() || it == '"' }.take(200)
        val data = MultipartBody.Builder().setType(MultipartBody.FORM).apply {
            fields.forEach { (key, value) -> addFormDataPart(key, value) }
            addFormDataPart("file", safeName.ifBlank { "attachment" }, bytes.toRequestBody("application/octet-stream".toMediaType()))
        }.build()
        return fetch(endpoint(base, path, profile), "POST", data, 1_048_576).json()
    }

    internal suspend fun uploadStream(profile: String, path: String, name: String, body: RequestBody): JSONObject {
        val data = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("path", path)
            .addFormDataPart("overwrite", "false")
            .addFormDataPart("file", name, body).build()
        return fetch(endpoint(base, "/api/files/upload-stream", profile), "POST", data, 1_048_576).json()
    }

    suspend fun socketRequest(profile: String): Request = ticketed(endpoint(base, "/api/ws", profile))

    fun displayRequest(grant: DisplayGrant): Request {
        guard()
        val url = endpoint(base, com.hqbot.android.viewer.DISPLAY_PATH).newBuilder()
            .addQueryParameter("display_ticket", grant.ticket).build()
        return Request.Builder().url(url).access(auth).build()
    }

    suspend fun pluginSocket(path: String, params: Map<String, String>): Request {
        if (readOnly && (!browserStreamPath(path) || params.isNotEmpty())) readOnlyError()
        guard()
        require(path == "/api/plugins/hermes-hq-push/terminal" || browserStreamPath(path) && params.isEmpty())
        val builder = endpoint(base, path).newBuilder()
        params.forEach { (key, value) ->
            require(key !in setOf("token", "ticket"))
            builder.addQueryParameter(key, value)
        }
        return ticketed(builder.build())
    }

    private suspend fun ticketed(target: HttpUrl): Request {
        if (auth.text("provider") == "loopback" && client.socketFactory is SshTunnel) {
            val token = mutex.withLock {
                renew(auth)
                auth.text("token")
            }
            return Request.Builder().url(target.newBuilder().addQueryParameter("token", token).build()).build()
        }
        val ticket = fetch(endpoint(base, "/api/auth/ws-ticket"), "POST", null, 1024L * 1024,
            connectionTicket = true).json().text("ticket")
        if (ticket.length !in 1..8192) throw GatewayError("The gateway didn’t provide a valid connection ticket.")
        val url = target.newBuilder().addQueryParameter("ticket", ticket).build()
        return Request.Builder().url(url).access(auth).build()
    }
}
