package com.hqbot.android.weblinks

import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.Dispatcher
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response

/**
 * Installed as the actual route resolver on exactly one call. No check-then-resolve race, cached
 * verdict, IP-literal shortcut, or second client lookup. All returned addresses must pass.
 */
internal class PreviewDns(
    private val host: String,
    private val resolver: Dns = Dns.SYSTEM,
) : Dns {
    @Volatile private var checked: Set<InetAddress> = emptySet()

    override fun lookup(hostname: String): List<InetAddress> {
        checked = emptySet()
        if (hostname != host) throw PreviewRefused()
        // Absolute name prevents local DNS search domains from being appended to a short name.
        val answers = resolver.lookup("$hostname.").toList()
        if (answers.isEmpty() || answers.any { !publicAddress(it.address) }) throw PreviewRefused()
        val pinned = answers.map { InetAddress.getByAddress(it.address) }.distinct()
        checked = pinned.toSet()
        return pinned
    }

    fun accepts(peer: InetAddress?, route: InetAddress?): Boolean =
        peer != null && peer == route && peer in checked && publicAddress(peer.address)

    companion object {
        fun publicAddress(bytes: ByteArray): Boolean {
            fun u(index: Int) = bytes[index].toInt() and 255
            if (bytes.size == 4) {
                val a = u(0)
                val b = u(1)
                val c = u(2)
                return !(a == 0 || a == 10 || a == 127 || a >= 224 ||
                    (a == 100 && b in 64..127) || (a == 169 && b == 254) ||
                    (a == 172 && b in 16..31) ||
                    (a == 192 && (b == 168 || (b == 0 && (c == 0 || c == 2)) || (b == 88 && c == 99))) ||
                    (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100))) ||
                    (a == 203 && b == 0 && c == 113))
            }
            // Restrict IPv6 to native global unicast. Exclude transition mechanisms, mapped and
            // translated addresses, documentation ranges, special assignments and scoped addresses.
            if (bytes.size != 16 || u(0) !in 0x20..0x3f) return false
            val prefix = (u(0) shl 8) or u(1)
            if (prefix == 0x2001 && (u(2) < 2 || (u(2) == 0x0d && u(3) == 0xb8))) return false
            if (prefix == 0x2002 || prefix == 0x3ffe || (prefix == 0x3fff && u(2) < 0x10)) return false
            if ((u(8) == 0 || u(8) == 2) && u(9) == 0 && u(10) == 0x5e && u(11) == 0xfe) return false
            return true
        }
    }
}

/** A fresh transport per preview owner. No gateway client, browser, global cookie store or disk cache. */
internal class WebLinkTransport : PreviewTransport, Closeable {
    private val baseLazy = lazy { isolatedClient() }
    private val base: OkHttpClient get() = baseLazy.value

    override fun close() {
        if (!baseLazy.isInitialized()) return
        val client = baseLazy.value
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }

    override suspend fun read(url: HttpUrl): PreviewResponse {
        if (WebLinkPolicy.metadataUrl(url.toString()) != url) throw PreviewRefused()
        return request(url, htmlTypes, ::readResponse)
    }

    suspend fun photo(url: HttpUrl): ByteArray {
        if (WebLinkPolicy.photoUrl(url.toString()) != url) throw PreviewRefused()
        return request(url, photoTypes, ::readPhoto)
    }

    private suspend fun <T> request(url: HttpUrl, accept: String, decode: (Response) -> T): T {
        val dns = PreviewDns(url.host)
        val client = base.newBuilder().dns(dns).addNetworkInterceptor { chain ->
            // This interceptor runs after TLS negotiation and before HTTP headers or the path go out.
            val connection = chain.connection() ?: throw PreviewRefused()
            val route = connection.route()
            val request = chain.request()
            if (route.proxy.type() != Proxy.Type.DIRECT || connection.handshake() == null ||
                !dns.accepts(connection.socket().inetAddress, route.socketAddress.address) ||
                !permittedRequest(request, url, accept)) throw PreviewRefused()
            val response = chain.proceed(request)
            // A 503 with Retry-After: 0 can otherwise trigger an automatic follow-up in OkHttp.
            if (response.code != 200 && response.code !in redirectCodes) {
                chain.call().cancel()
                response.close()
                throw PreviewRefused()
            }
            response
        }.build()
        return suspendCancellableCoroutine { continuation ->
            val call = client.newCall(pageRequest(url, accept))
            continuation.invokeOnCancellation { call.cancel() }
            if (!continuation.isActive) return@suspendCancellableCoroutine
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    continuation.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    val result = try {
                        response.use {
                            try {
                                decode(it)
                            } finally {
                                // Abort before close can drain any remainder of a page or a redirect body.
                                call.cancel()
                            }
                        }
                    } catch (e: Exception) {
                        continuation.resumeWithException(e)
                        return
                    }
                    continuation.resume(result)
                }
            })
        }
    }

    companion object {
        private val redirectCodes = setOf(301, 302, 303, 307, 308)
        private val allowedHeaders = setOf("host", "user-agent", "accept", "accept-encoding", "cache-control", "connection")
        private val libraryAgent = Regex("""okhttp/[0-9.]+""")
        private const val photoTypes = "image/jpeg,image/png,image/webp"
        private const val htmlTypes = "text/html,application/xhtml+xml"

        internal fun isolatedClient(): OkHttpClient = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .proxy(Proxy.NO_PROXY)
            .cache(null)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .protocols(listOf(Protocol.HTTP_1_1))
            .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
            .dispatcher(Dispatcher().apply {
                maxRequests = 3
                maxRequestsPerHost = 2
            })
            .callTimeout(5, TimeUnit.SECONDS)
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(5, TimeUnit.SECONDS)
            .writeTimeout(5, TimeUnit.SECONDS)
            .build()

        internal fun pageRequest(url: HttpUrl, accept: String = htmlTypes): Request = Request.Builder().url(url)
            .get()
            .header("Accept", accept)
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-store")
            .header("Connection", "close")
            .build()

        internal fun permittedRequest(request: Request, url: HttpUrl, accept: String = htmlTypes): Boolean =
            request.method == "GET" && request.url == url && request.body == null &&
                request.header("Host") == url.host && request.header("Accept") == accept &&
                request.header("Accept-Encoding") == "identity" && request.header("Cache-Control") == "no-store" &&
                request.header("Connection") == "close" &&
                request.header("User-Agent")?.let { libraryAgent.matches(it) } != false &&
                request.headers.names().all { it.lowercase() in allowedHeaders && request.headers(it).size == 1 }

        internal const val photoLimit = 3 * 1024 * 1024

        internal fun readPhoto(response: Response): ByteArray {
            val mime = response.headers("Content-Type").singleOrNull()?.substringBefore(';')?.trim()?.lowercase()
            if (response.code != 200 || mime !in photoTypes.split(',') ||
                response.headers("Content-Encoding").any { !it.equals("identity", true) } ||
                response.headers("Content-Disposition").isNotEmpty()) throw PreviewRefused()
            val body = response.body ?: throw PreviewRefused()
            if (body.contentLength() > photoLimit || body.contentLength() == 0L) throw PreviewRefused()
            val source = body.source()
            if (source.request(photoLimit + 1L)) throw PreviewRefused()
            val bytes = source.readByteArray()
            if (bytes.isEmpty() || body.contentLength() >= 0 && body.contentLength() != bytes.size.toLong())
                throw PreviewRefused()
            return bytes
        }

        internal fun readResponse(response: Response): PreviewResponse {
            if (response.code in redirectCodes) {
                val location = response.headers("Location").singleOrNull() ?: throw PreviewRefused()
                return PreviewResponse.Redirect(location)
            }
            if (response.code != 200 || response.headers("Content-Encoding").any { !it.equals("identity", true) } ||
                response.headers("Content-Disposition").isNotEmpty()) throw PreviewRefused()
            val type = response.headers("Content-Type").singleOrNull() ?: throw PreviewRefused()
            if (!WebLinkTitles.html(type)) throw PreviewRefused()
            val body = response.body ?: throw PreviewRefused()
            return PreviewResponse.Html(type, WebLinkTitles.readPrefix(body.byteStream()))
        }
    }
}
