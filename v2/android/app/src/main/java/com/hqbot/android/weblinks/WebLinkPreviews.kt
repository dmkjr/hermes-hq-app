package com.hqbot.android.weblinks

import java.io.Closeable
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl

/** Reserved names, in-memory responses only. There is deliberately no transport in demo mode. */
object WebLinkDemoData {
    const val guide = "https://garden.example/field-notes"
    const val label = "[Planting calendar](https://garden.example/calendar)"
    const val unavailable = "https://archive.example/spring-notes#seeds"
    const val title = "A field guide to the rooftop garden"
    const val message = "Here are the notes from the garden.\n\n$guide\n\nSee the $label for dates.\n\n$unavailable"
}

/**
 * Share one instance across the active account's transcript. Close and replace it on opt-out,
 * account switch or sign-out. This cache retains only eligible page addresses and plain titles.
 */
class WebLinkPreviews private constructor(
    val preferences: WebLinkPreferences,
    val isDemo: Boolean,
    excludedHosts: Set<String>,
    private val transport: PreviewTransport?,
    private val nowMillis: () -> Long = { System.nanoTime() / 1_000_000L },
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
) : Closeable {
    private class Flight(val result: Deferred<TitleResult>, var readers: Int = 0)

    private val excluded = excludedHosts.map { it.trim().trimEnd('.').lowercase(Locale.ROOT) }
        .filter { it.isNotBlank() }.toSet()
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val permits = Semaphore(3)
    private val lock = Any()
    private val pages = LinkedHashMap<HttpUrl, String>(64, 0.75f, true)
    private val refused = LinkedHashMap<HttpUrl, Unit>()
    private val cooling = LinkedHashMap<HttpUrl, Long>()
    private val flights = HashMap<HttpUrl, Flight>()
    private var closed = false

    private fun key(link: WebLink): HttpUrl? {
        if (link.presentation != WebLinkPresentation.AddressCard) return null
        if (isDemo) return when (link.url) {
            WebLinkDemoData.guide, WebLinkDemoData.unavailable -> link.target.url
            else -> null
        }
        if (preferences != WebLinkPreferences.ReviewedTitles || transport == null) return null
        return WebLinkPolicy.metadataUrl(link.url, excluded)
    }

    /** A synchronous first frame for an already displayed card. Never initiates a read. */
    fun known(link: WebLink): String? {
        val key = key(link) ?: return null
        return synchronized(lock) { pages[key] }
    }

    /**
     * Call from a visible row's coroutine, cancelling that coroutine as soon as it leaves view.
     * Repeated addresses share a job. The last departing reader cancels the underlying OkHttp call.
     */
    suspend fun title(link: WebLink, visible: Boolean): String? {
        currentCoroutineContext().ensureActive()
        if (!visible) return null
        val key = key(link) ?: return null
        val flight = synchronized(lock) {
            if (closed || key in refused) return null
            pages[key]?.let { return it }
            cooling[key]?.let {
                if (nowMillis() < it) return null
                cooling.remove(key)
            }
            val shared = flights[key] ?: run {
                if (flights.size >= maxPending) return null
                val result = scope.async(start = CoroutineStart.LAZY) {
                    permits.withPermit {
                        currentCoroutineContext().ensureActive()
                        load(key)
                    }
                }
                Flight(result).also { flights[key] = it }
            }
            shared.readers++
            shared
        }
        try {
            val answer = flight.result.await()
            currentCoroutineContext().ensureActive()
            return synchronized(lock) {
                if (closed) return null
                if (flights[key] === flight) {
                    flights.remove(key)
                    when (answer) {
                        is TitleResult.Found -> pages.keep(key, answer.title, maxPages)
                        TitleResult.Refused -> refused.keep(key, Unit, maxRefused)
                        TitleResult.Transient -> cooling.keep(key, nowMillis() + retryMillis, maxCooling)
                    }
                }
                (answer as? TitleResult.Found)?.title
            }
        } catch (cancelled: CancellationException) {
            // Closing the owner cancels its child job. A cancelled row still propagates cancellation.
            currentCoroutineContext().ensureActive()
            return null
        } finally {
            synchronized(lock) {
                flight.readers--
                if (flight.readers == 0 && flights[key] === flight) {
                    flights.remove(key)
                    flight.result.cancel()
                }
            }
        }
    }

    private suspend fun load(key: HttpUrl): TitleResult {
        if (isDemo) {
            delay(350)
            return if (key.toString() == WebLinkDemoData.guide) TitleResult.Found(WebLinkDemoData.title)
            else TitleResult.Refused
        }
        val reader = transport ?: return TitleResult.Refused
        if (preferences != WebLinkPreferences.ReviewedTitles) return TitleResult.Refused
        // One budget includes the resolver, redirects and body read. No periodic background retries.
        return withTimeoutOrNull(5_000L) { WebLinkTitles.fetch(key, excluded, reader) } ?: TitleResult.Transient
    }

    private fun <V> LinkedHashMap<HttpUrl, V>.keep(key: HttpUrl, value: V, limit: Int) {
        put(key, value)
        if (size > limit) remove(keys.first())
    }

    override fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            pages.clear()
            cooling.clear()
            refused.clear()
            flights.clear()
        }
        scope.cancel()
        (transport as? Closeable)?.close()
    }

    companion object {
        internal const val maxPages = 64
        internal const val maxPending = 64
        internal const val maxCooling = 128
        internal const val maxRefused = 512
        internal const val retryMillis = 60_000L

        /** Pass saved gateway hostnames (without credentials, paths or ports) as [excludedHosts]. */
        fun forDevice(
            preferences: WebLinkPreferences = WebLinkPreferences.LocalCards,
            excludedHosts: Set<String> = emptySet(),
        ): WebLinkPreviews = WebLinkPreviews(
            preferences, false, excludedHosts,
            if (preferences == WebLinkPreferences.ReviewedTitles) WebLinkTransport() else null,
        )

        fun offlineDemo(): WebLinkPreviews =
            WebLinkPreviews(WebLinkPreferences.LocalCards, true, emptySet(), null)

        internal fun withTransport(
            preferences: WebLinkPreferences,
            transport: PreviewTransport,
            excludedHosts: Set<String> = emptySet(),
            nowMillis: () -> Long = { System.nanoTime() / 1_000_000L },
            dispatcher: CoroutineDispatcher = Dispatchers.Default,
        ): WebLinkPreviews = WebLinkPreviews(preferences, false, excludedHosts, transport, nowMillis, dispatcher)
    }
}
