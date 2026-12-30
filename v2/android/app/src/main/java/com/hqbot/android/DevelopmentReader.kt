package com.hqbot.android

import java.io.Closeable
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

internal class DevelopmentFile(val mime: String, val bytes: ByteArray)

/** The private app preview is a bounded reader of one development site. The web view cannot
 * supply methods, cookies, authority, extra headers, a return address or another destination. */
internal class DevelopmentReader(
    private val port: Int, private val client: OkHttpClient, private val active: () -> Boolean,
    private val clock: () -> Long = System::nanoTime
) : Closeable {
    private val closed = AtomicBoolean(false)
    private val permits = Semaphore(4)
    private val last = AtomicLong(clock())
    private val remaining = AtomicLong(48L * 1024 * 1024)

    private fun live(): Boolean {
        if (closed.get()) return false
        if (!active() || clock() - last.get() > TimeUnit.MINUTES.toNanos(15)) {
            close()
            return false
        }
        return true
    }

    fun get(input: String): DevelopmentFile? {
        if (!live()) return null
        val url = previewResource(input, port) ?: return null
        if (!permits.tryAcquire(4, TimeUnit.SECONDS)) return null
        return try {
            if (!live() || remaining.get() <= 0L) return null
            last.set(clock())
            val request = Request.Builder().url(url).get()
                .header("Host", "127.0.0.1:$port")
                .header("Cache-Control", "no-store")
                .header("Accept-Encoding", "identity").build()
            client.newCall(request).execute().use { response ->
                if (!live() || response.code != 200 || response.request.url != url ||
                    response.header("Content-Encoding").orEmpty().let { it.isNotEmpty() && it != "identity" }) return null
                val body = response.body ?: return null
                val type = body.contentType() ?: return null
                val mime = type.type + "/" + type.subtype
                if (mime !in allowed) return null
                val cap = minOf(8L * 1024 * 1024, remaining.get())
                if (cap <= 0 || body.contentLength() > cap || body.source().request(cap + 1)) return null
                val bytes = body.bytes()
                if (!live() || remaining.addAndGet(-bytes.size.toLong()) < 0) return null
                DevelopmentFile(mime, bytes)
            }
        } catch (_: Exception) { null }
        finally { permits.release() }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }

    companion object {
        private val allowed = setOf("text/html", "text/css", "text/plain", "image/png", "image/jpeg", "image/gif",
            "image/webp", "image/avif", "image/svg+xml", "image/x-icon", "font/woff", "font/woff2", "font/ttf",
            "font/otf", "application/javascript", "text/javascript", "application/json")
    }
}

internal fun previewResource(raw: String, port: Int): HttpUrl? {
    if (port !in 1024..65535 || raw.length !in 1..8192 || !raw.startsWith('/') || raw.startsWith("//") ||
        raw.any { it == '\\' || it == '#' || it.isWhitespace() || it.isISOControl() } ||
        Regex("(?i)%(?:00|0a|0d|5c)").containsMatchIn(raw)) return null
    val path = raw.substringBefore('?')
    if (Regex("(?i)%(?:2e|2f)").containsMatchIn(path) || path.split('/').any { it == "." || it == ".." }) return null
    val url = "http://$SSH_VIRTUAL_HOST:$port$raw".toHttpUrlOrNull() ?: return null
    return url.takeIf { it.scheme == "http" && it.host == SSH_VIRTUAL_HOST && it.port == port &&
        it.username.isEmpty() && it.password.isEmpty() && it.fragment == null }
}
