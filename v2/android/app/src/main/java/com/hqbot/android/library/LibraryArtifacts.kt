package com.hqbot.android.library

import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import org.json.JSONObject

internal data class ArtifactChat(
    val owner: String, val id: String, val title: String, val time: Long, val cwd: String,
    val messageCount: Int = -1, val running: Boolean = false
) {
    val key get() = owner + "\u001f" + id
    val cacheable get() = !running && time > 0 && messageCount >= 0
}

internal data class Artifact(val file: LibraryFile, val count: Int = 1, val mentions: List<LibraryFile> = listOf(file)) {
    fun matches(query: String) = query.isBlank() || listOf(file.name, file.path, file.profile).any { it.contains(query, true) } ||
        mentions.any { it.chat.contains(query, true) }
}

internal data class ArtifactShelf(
    val artifacts: List<Artifact>, val scanned: Int, val skipped: Int, val missingBots: Int, val hasOlder: Boolean,
    val hasDeep: Boolean = false
)

internal fun groupArtifacts(values: List<Artifact>): List<Artifact> = values.groupBy { it.file.id }.values
    .map { rows ->
        val ordered = rows.sortedByDescending { it.file.time }
        Artifact(ordered.first().file, rows.sumOf { it.count }, ordered.flatMap { it.mentions }.distinctBy { it.session })
    }.sortedByDescending { it.file.time }

/** Pinning changes placement and title. A pin is not another copy of a chat attachment. */
internal fun mergePinnedArtifacts(pins: List<Artifact>, index: List<Artifact>): List<Artifact> {
    if (pins.isEmpty()) return index
    val indexed = index.associateBy { it.file.id }
    val grouped = pins.groupBy { it.file.id }
    val head = grouped.map { (id, records) ->
        val pin = records.first()
        val history = indexed[id]
        val sources = (history?.mentions.orEmpty() + records.flatMap { it.mentions })
            .filter { it.id == id && validSession(it.session) }.distinctBy { it.session }
        val file = pin.file.copy(
            bytes = pin.file.bytes.takeIf { it >= 0 } ?: history?.file?.bytes ?: -1L,
            session = pin.file.session.ifBlank { history?.file?.session.orEmpty() },
            chat = pin.file.chat.ifBlank { sources.firstOrNull { it.session == pin.file.session }?.chat.orEmpty() }
        )
        Artifact(file, history?.count ?: 1, sources)
    }
    return head + index.filterNot { it.file.id in grouped }
}

internal fun LibraryFile.isHidden(keys: Set<String>) = keys.isNotEmpty() && (id in keys || hiddenKey in keys)

internal fun artifactChat(row: JSONObject, bot: String): ArtifactChat? {
    val id = row.word("id").ifBlank { row.word("session_id") }
    if (!validSession(id) || !row.belongsTo(bot) || row.optBoolean("hidden") || row.optBoolean("archived") ||
        row.text("source") in setOf("subagent", "tool") || row.optBoolean("is_group")) return null
    val time = listOf("last_active", "last_active_at", "started_at").maxOf { millis(row.opt(it)) }
    val title = row.text("title").ifBlank { row.text("root_title") }.ifBlank { row.text("preview") }
    val cwd = GatewayPath.normal(row.text("cwd").ifBlank { row.text("workspace") }).orEmpty()
    return ArtifactChat(bot, id, safeLabel(title).take(256).ifBlank { "Untitled chat" }, time, cwd,
        row.optInt("message_count", -1), row.optBoolean("running"))
}

/** Extract output metadata only. Never visit tool inputs or fetch a referenced resource while indexing. */
internal object ArtifactCollector {
    private const val formats = "png|jpe?g|gif|webp|avif|svg|heic|heif|bmp|tiff?|mp[34]|m4[av]|aac|wav|flac|ogg|opus|webm|mov|mkv|pdf|md|txt|html?|json|csv|tsv|docx?|xlsx?|pptx?|rtf|zip|tar|gz|pages|key|numbers|epub|odt|ods"
    private val useful = Regex("""(?i)\.(?:$formats)$""")
    private val images = Regex("""(?i)\.(?:png|jpe?g|gif|webp|avif|svg|heic|heif|bmp|tiff?)$""")
    private val outputs = Regex("""(?i)(?:^|_)(?:creat(?:e|ion)|write|render|produc(?:e|tion)|generat(?:e|ion)|save|export|download|build|record|synthesize|speech|tts|bfl_flux3)(?:_|$)""")
    private val strongKey = Regex("""(?i)(?:artifact_(?:path|url|image|file)|files?_(?:created|written|generated|modified)|(?:generated|result|output)_(?:file|image|path|url)|saved_path|saved_to|media_tag)""")
    private val productKey = Regex("""(?i)(?:paths?|file(?:name|s)?|file_path|local_path|url|image(?:s|_path)?|video|audio|media|artifacts?|attachments?|output|result|download_url)""")
    private val ignoreKey = Regex("""(?i)(?:input|args|arguments|env|request|history|context|reasoning|thinking|metadata|prompt|tool_calls)""")
    private val summary = Regex("""(?i)^\s*\[(?:CONTEXT COMPACTION|CONTEXT SUMMARY\]:|PRIOR CONTEXT\b)""")
    private val noise = Regex("""(?i)(?:\.hermes/(?:[^/]+/)*(?:[^/]*_state|state|cache/(?:images|screenshots))|\.cache/pip|library/caches/pip|[^/]*email[_-]?evidence[^/]*)/|(?:mail|outlook|inbox|icloud)[^/]*/.*(?:part-?\d+|image\d\d\d)\.[a-z]+$|(?:^|/)(?:favicon|apple-touch-icon|android-chrome|computer_use_|browser_screenshot_)[^/]*\.(?:png|ico|svg|jpe?g|webp)$""")
    private val junkUrl = Regex("""(?i)(?:unsubscribe|opt[-_]?out|mail[-_]?preferences|/track(?:ing)?/|/(?:pixel|beacon|1x1|spacer)\.|sendgrid\.net/|list-manage\.com/|\.mailchi\.mp/)""")
    private val markdown = Regex("""!?\[([^\]\n]{0,512})]\(\s*<?([^)\n>]{1,4096})>?\s*\)""")
    private val media = Regex("""(?i)(?:MEDIA:|::preview\s+)[ \t]*["'`]?([^\r\n"'`]{1,4096})""")
    private val mediaEnd = Regex("""(?i)\.(?:$formats)(?=$|[\s*,:;!?)])""")
    private val preview = Regex("""(?i)::preview\s*\{[^}\r\n]{0,200}?\bfile\s*=\s*["']([^"'\r\n]{1,4096})["']""")
    private val plainPath = Regex("""(?i)(?:^|[\s("'`])((?:/|~/|\./|[a-z]:[\\/]|\\\\)[^\s"'`<>()\[\]]{1,4096})""")
    private val url = Regex("""(?i)\bhttps?://[^\s<>"'`)\]*\\]{1,4096}""")
    private val ineligible = setOf("pending", "toolFailed", "tool_failed", "commentary", "is_error", "failed", "interrupted",
        "isPending", "isStreaming", "_compressed_summary", "is_compaction_summary", "forwarded")
    private val trustedRoles = setOf("assistant", "tool", "user")

    fun page(chat: ArtifactChat, rows: List<JSONObject>): List<Artifact> {
        val found = linkedMapOf<String, Artifact>()
        for (row in rows) {
            val role = row.text("role")
            if (role !in trustedRoles || !row.belongsTo(chat.owner) || ineligible.any { row.optBoolean(it) } ||
                failed(row) || !row.isNull("delivery") && row.opt("delivery") != false && row.opt("delivery") != "" ||
                row.text("phase") in setOf("commentary", "analysis") || row.text("type") in setOf("reasoning", "thinking")) continue
            val tool = role == "tool"
            val name = row.text("tool_name").ifBlank { row.text("name") }.trim().lowercase()
            if (tool && (name == "computer_use" || name.startsWith("browser_") || name == "vision_analyze")) continue
            val shell = tool && name == "terminal"
            val producer = tool && outputs.containsMatchIn(name)
            val content = row.opt("content")
            val body = when (content) {
                is String -> content
                is JSONArray -> (0 until minOf(100, content.length())).mapNotNull { i ->
                    val part = content.optJSONObject(i) ?: return@mapNotNull null
                    if (part.text("type") !in listOf("text", "output_text", "input_text")) null else part.text("text")
                }.joinToString("\n")
                else -> row.text("text").ifBlank { row.text("result") }
            }.take(512_000)
            if (summary.containsMatchIn(body)) continue
            val time = millis(row.opt("timestamp") ?: row.opt("time") ?: row.opt("created_at")).takeIf { it > 0 } ?: chat.time
            val perMessage = linkedMapOf<String, LibraryFile>()

            fun add(input: String, explicit: Boolean = false, title: String = "", size: Long = -1L) {
                if (perMessage.size >= 256 || input.length > 4096 || found.size > 5000) return
                var candidate = input.trim().trim('`', '\'', '"').trimEnd('*', '`', ',', ';', '!', ')')
                if (candidate.startsWith("#media:")) candidate = decoded(candidate.removePrefix("#media:")) ?: return
                if (!safeValue(candidate)) return
                val href = webLink(candidate)
                val value = if (href != null) {
                    if (shell || !allowedLink(href) || junkUrl.containsMatchIn(candidate)) return
                    candidate
                } else {
                    if (!explicit && (!useful.containsMatchIn(candidate) || !looksLikePath(candidate))) return
                    val path = GatewayPath.fromReference(candidate, chat.cwd) ?: return
                    if ((!explicit && noise.containsMatchIn(path.replace('\\', '/'))) || shell && images.containsMatchIn(path)) return
                    path
                }
                val label = if (href != null) safeLabel(title).ifBlank {
                    href.host + href.path.orEmpty().takeUnless { it == "/" }.orEmpty()
                }.take(260) else ""
                if (!perMessage.containsKey(value)) perMessage[value] = LibraryFile(chat.owner, value, chat.id, chat.title,
                    size, time, label)
            }

            fun scan(raw: String) {
                val value = raw.take(512_000)
                for (match in preview.findAll(value)) add(match.groupValues[1], !shell)
                val withoutMedia = media.replace(value) { match ->
                    val words = match.groupValues[1]
                    for (part in words.split(Regex("""(?i)\s+MEDIA:\s*"""), limit = 16)) {
                        val end = mediaEnd.find(part)?.range?.last
                        add(if (end != null) part.take(end + 1) else part, !shell)
                    }
                    " "
                }
                val unlinked = markdown.replace(withoutMedia) { match ->
                    var target = match.groupValues[2].trim()
                    if (target.startsWith("/") || target.startsWith("~/") || target.startsWith("./"))
                        target = decoded(target).orEmpty()
                    if (looksLikePath(target) || target.startsWith("#media:") || webLink(target) != null)
                        add(target, false, match.groupValues[1])
                    " "
                }
                for (m in plainPath.findAll(unlinked)) add(m.groupValues[1].trimEnd('.', ',', ':', ';', '!', '?', '*'))
                if (!shell) for (m in url.findAll(unlinked)) add(m.value.trimEnd('.', ',', ':', ';', '!', '?', '*'))
            }

            if (tool) {
                val parsed = when {
                    content is JSONObject || content is JSONArray -> content
                    row.opt("result") is JSONObject -> row.optJSONObject("result")
                    body.trimStart().startsWith("{") -> runCatching { strictObject(body, 512_000) }.getOrNull() ?: continue
                    body.trimStart().startsWith("[") -> runCatching {
                        strictObject("{\"items\":" + body + "}", 512_016).optJSONArray("items")
                    }.getOrNull() ?: continue
                    else -> null
                }
                if (parsed is JSONObject && failed(parsed)) continue
                var remaining = 400
                fun visit(value: Any?, key: String, depth: Int) {
                    if (--remaining < 0 || depth > 6 || ignoreKey.matches(key)) return
                    when (value) {
                        is JSONObject -> if (!failed(value)) {
                            value.keys().asSequence().take(100).forEach { child -> visit(value.opt(child), child, depth + 1) }
                        }
                        is JSONArray -> for (i in 0 until minOf(100, value.length())) visit(value.opt(i), key, depth + 1)
                        is String -> when {
                            shell && key in setOf("output", "stdout", "path") -> scan(value)
                            strongKey.matches(key) || producer && productKey.matches(key) ->
                                add(value.removePrefix("MEDIA:").trim())
                        }
                    }
                }
                if (parsed != null) visit(parsed, "", 0) else if (producer || shell) scan(body)
                if (producer) add(row.text("imagePath").ifBlank { row.text("image_path") }, true)
            } else {
                for (key in listOf("files", "attachments")) {
                    for (item in row.items(key).take(256)) {
                        if (!item.optBoolean("roomFile") && item.text("mime") != "inode/directory")
                            add(item.text("path").ifBlank { item.text("file_path") }, true, size = item.optLong("bytes", -1L))
                    }
                }
                if (role == "assistant") scan(body)
            }
            for ((value, file) in perMessage) {
                val old = found[value]
                val recent = if (old != null && old.file.time > time) old.file else file
                found[value] = Artifact(recent, (old?.count ?: 0) + 1)
            }
        }
        return found.values.toList()
    }

    private fun looksLikePath(value: String) = value.startsWith("/") || value.startsWith("~/") ||
        value.startsWith("./") || value.startsWith("file:///") || value.startsWith("sandbox:/") ||
        value.startsWith("\\\\") || value.length > 2 && value[1] == ':' && value[2] in "\\/"

    private fun failed(data: JSONObject) = data.opt("success") == false || data.opt("ok") == false ||
        !data.isNull("error") && data.opt("error") != false && data.opt("error") != "" ||
        data.optInt("exit_code", 0) != 0

    private fun allowedLink(uri: URI): Boolean {
        val host = uri.host.lowercase().trimEnd('.')
        return uri.query == null && uri.fragment == null && host != "localhost" && !host.endsWith(".localhost") &&
            host != "0.0.0.0" && !host.startsWith("127.") && host != "[::1]" && host != "::1"
    }
}

private suspend fun LibraryClient.listChats(owner: String, offset: Int): Pair<List<ArtifactChat>, Boolean> {
    val data = read("/api/profiles/sessions?limit=50&offset=$offset&min_messages=1&archived=exclude&order=recent", owner)
    val key = if (data.has("sessions")) "sessions" else "items"
    check(data.optJSONArray(key) != null) { "Couldn’t list recent chats." }
    val rows = data.items(key)
    return rows.take(50).mapNotNull { artifactChat(it, owner) } to (rows.size >= 50)
}

private const val DEFAULT_MAX_PAGES_PER_CHAT = 3
private const val DEEP_SCAN_MAX_PAGES = 50

private suspend fun LibraryClient.chatFiles(chat: ArtifactChat, deepScan: Boolean = false): Pair<List<Artifact>, Boolean> {
    val maxPages = if (deepScan) DEEP_SCAN_MAX_PAGES else DEFAULT_MAX_PAGES_PER_CHAT
    val windowSize = maxPages * 100
    val collected = mutableListOf<Artifact>()
    var offset = if (!deepScan && chat.messageCount > windowSize) chat.messageCount - windowSize else 0
    var truncated = offset > 0
    var clampedRetry = false
    val visited = hashSetOf<String>()
    var pageCount = 0
    do {
        currentCoroutineContext().ensureActive()
        val response = read("/api/sessions/" + encoded(chat.id) +
            "/messages?limit=100&offset=$offset&order=oldest&include_compacted=true", chat.owner)
        val key = if (response.has("messages")) "messages" else "items"
        val messages = response.optJSONArray(key) ?: error("Couldn’t read this chat.")
        check(messages.length() <= 1000 && !response.optBoolean("reset") && response.opt("available") != false &&
            (response.isNull("session_id") || response.word("session_id") == chat.id)) {
            "This chat changed during indexing."
        }
        val rows = response.items(key)
        check(rows.size == messages.length() && rows.all { it.belongsTo(chat.owner) }) { "The chat changed while indexing." }
        val first = rows.firstOrNull()?.word("id")?.ifBlank { null }
        if (first != null && !visited.add(first)) error("HQ returned this chat page twice.")
        check(++pageCount <= 1000) { "This chat is too large to index on this device." }
        val pagination = response.optJSONObject("pagination")
        val limit = pagination?.optInt("limit", 100)?.coerceAtLeast(1) ?: 100
        val total = pagination?.optInt("total", -1) ?: -1
        if (!clampedRetry && pageCount == 1 && offset > 0 && messages.length() == 0 && total in 0 until offset) {
            clampedRetry = true
            offset = (total - windowSize).coerceAtLeast(0)
            truncated = offset > 0
            pageCount = 0
            continue
        }
        collected += ArtifactCollector.page(chat, rows)
        offset += messages.length()
        if (messages.length() == 0 || pagination?.opt("has_more") == false || total >= 0 && offset >= total ||
            (messages.length() < limit && pagination?.opt("has_more") != true)) break
        if (pageCount >= maxPages) {
            truncated = true
            break
        }
        check(offset < 100_000) { "This chat is too large to index on this device." }
    } while (true)
    return groupArtifacts(collected) to truncated
}

/** Account-keyed bounded LRU cache with per-chat ref-counted singleflight. Cleared on account switch/sign-out. */
internal object ArtifactIndexStore {
    internal data class AccountKey(val account: String, val demo: Boolean)
    internal data class Entry(val chat: ArtifactChat, val items: List<Artifact>, val deep: Boolean, val truncated: Boolean)
    private data class FlightKey(val account: AccountKey, val chatKey: String, val deep: Boolean)
    private class Flight(
        val generation: Long,
        val chat: ArtifactChat,
        val deferred: Deferred<Pair<List<Artifact>, Boolean>>,
        var readers: Int = 0,
    )

    private const val MAX_ACCOUNTS = 2
    private const val MAX_CHATS_PER_ACCOUNT = 300

    private val lock = Any()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val generations = HashMap<AccountKey, Long>()
    private var globalEpoch = 0L
    private val byAccount = LinkedHashMap<AccountKey, LinkedHashMap<String, Entry>>(4, 0.75f, true)
    private val flights = HashMap<FlightKey, Flight>()

    private fun currentGenLocked(account: AccountKey): Long = generations[account] ?: globalEpoch

    fun generation(account: AccountKey): Long = synchronized(lock) { currentGenLocked(account) }

    fun get(account: AccountKey, chatKey: String): Entry? = synchronized(lock) {
        byAccount[account]?.get(chatKey)
    }

    fun put(account: AccountKey, generation: Long, entry: Entry) = synchronized(lock) {
        val currentGen = currentGenLocked(account)
        if (generation != currentGen) return
        val table = byAccount.getOrPut(account) { LinkedHashMap(64, 0.75f, true) }
        table[entry.chat.key] = entry
        while (table.size > MAX_CHATS_PER_ACCOUNT) table.remove(table.keys.first())
        while (byAccount.size > MAX_ACCOUNTS) {
            val evicted = byAccount.keys.first()
            byAccount.remove(evicted)
            generations[evicted] = currentGenLocked(evicted) + 1L
            cancelFlightsLocked { it.account == evicted }
        }
    }

    fun clearAccount(account: String) = synchronized(lock) {
        for (demo in listOf(false, true)) {
            val key = AccountKey(account, demo)
            generations[key] = currentGenLocked(key) + 1L
        }
        byAccount.keys.removeAll { it.account == account }
        cancelFlightsLocked { it.account.account == account }
    }

    fun clearExceptAccount(account: String) = synchronized(lock) {
        val keepFalse = AccountKey(account, false)
        val keepTrue = AccountKey(account, true)
        val genFalse = currentGenLocked(keepFalse)
        val genTrue = currentGenLocked(keepTrue)
        globalEpoch = maxOf(globalEpoch, generations.values.maxOrNull() ?: 0L) + 1L
        generations.clear()
        generations[keepFalse] = genFalse
        generations[keepTrue] = genTrue
        byAccount.keys.removeAll { it.account != account }
        cancelFlightsLocked { it.account.account != account }
    }

    fun clearExcept(account: String, demo: Boolean) = synchronized(lock) {
        val keep = AccountKey(account, demo)
        val keepGen = currentGenLocked(keep)
        globalEpoch = maxOf(globalEpoch, generations.values.maxOrNull() ?: 0L) + 1L
        generations.clear()
        generations[keep] = keepGen
        byAccount.keys.removeAll { it != keep }
        cancelFlightsLocked { it.account != keep }
    }

    fun clearAll() = synchronized(lock) {
        globalEpoch = maxOf(globalEpoch, generations.values.maxOrNull() ?: 0L) + 1L
        generations.clear()
        byAccount.clear()
        cancelFlightsLocked { true }
    }

    private fun cancelFlightsLocked(predicate: (FlightKey) -> Boolean) {
        val iter = flights.entries.iterator()
        while (iter.hasNext()) {
            val (key, flight) = iter.next()
            if (predicate(key)) {
                iter.remove()
                flight.deferred.cancel()
            }
        }
    }

    suspend fun singleflight(
        account: AccountKey,
        generation: Long,
        chat: ArtifactChat,
        deep: Boolean,
        force: Boolean,
        work: suspend () -> Pair<List<Artifact>, Boolean>,
    ): Pair<List<Artifact>, Boolean> {
        if (force) return work()
        val key = FlightKey(account, chat.key, deep)
        val flight = synchronized(lock) {
            val existing = flights[key]
            val target = if (existing != null && existing.generation == generation &&
                existing.chat == chat && !existing.deferred.isCancelled
            ) {
                existing
            } else {
                val deferred = scope.async(start = CoroutineStart.LAZY) { work() }
                Flight(generation, chat, deferred).also { flights[key] = it }
            }
            target.readers++
            target
        }
        return try {
            flight.deferred.await()
        } finally {
            synchronized(lock) {
                flight.readers--
                if (flight.readers <= 0 && flights[key] === flight) {
                    flights.remove(key)
                    if (!flight.deferred.isCompleted) flight.deferred.cancel()
                }
            }
        }
    }
}

/** In-memory, per-account index. Only completed scans get a reusable stamp. */
internal class ArtifactIndex(private val client: LibraryClient) {
    private val accountKey = ArtifactIndexStore.AccountKey(client.account, client.demo)

    suspend fun load(
        profiles: List<String>, windows: Int = 1, force: Boolean = false, deepScan: Boolean = false,
        progress: suspend (ArtifactShelf) -> Unit = {}
    ): ArtifactShelf = coroutineScope {
        val chats = linkedMapOf<String, ArtifactChat>()
        var missing = 0
        var older = false
        var lastFailure: Exception? = null
        val owners = profiles.filter { it in client.bots }.distinct()
        for (group in owners.chunked(3)) {
            group.map { owner ->
                async {
                    try {
                        val rows = linkedMapOf<String, ArtifactChat>()
                        var more = false
                        for (page in 0 until windows.coerceIn(1, 6)) {
                            val (list, hasNext) = client.listChats(owner, page * 50)
                            val start = rows.size
                            list.forEach { rows[it.key] = it }
                            more = hasNext && rows.size > start
                            if (!more) break
                        }
                        Result.success(rows.values.toList() to more)
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        Result.failure(error)
                    }
                }
            }.awaitAll().forEach { outcome ->
                outcome.onSuccess { (items, more) ->
                    for (row in items) chats[row.key] = row
                    older = older || more
                }.onFailure {
                    missing++
                    lastFailure = it as? Exception
                }
            }
        }
        if (owners.isEmpty() || missing == owners.size) throw lastFailure ?: IllegalStateException("Choose a connected Bot.")
        val all = mutableListOf<Artifact>()
        var scanned = 0
        var skipped = 0
        var hasDeep = false
        fun shelf() = ArtifactShelf(groupArtifacts(all), scanned, skipped, missing, older && windows < 6, hasDeep)
        for (batch in chats.values.sortedByDescending { it.time }.chunked(3)) {
            val results = batch.map { chat ->
                val gen = ArtifactIndexStore.generation(accountKey)
                val previous = ArtifactIndexStore.get(accountKey, chat.key)
                async {
                    if (!force && chat.cacheable && previous?.chat == chat && (!deepScan || previous.deep)) {
                        return@async Triple(previous.items, false, previous.truncated)
                    }
                    try {
                        val (items, truncated) = ArtifactIndexStore.singleflight(accountKey, gen, chat, deepScan, force) {
                            client.chatFiles(chat, deepScan)
                        }
                        client.checkScope()
                        ArtifactIndexStore.put(accountKey, gen, ArtifactIndexStore.Entry(chat, items, deepScan, truncated))
                        Triple(items, false, truncated)
                    } catch (error: Exception) {
                        if (error is CancellationException) throw error
                        client.checkScope()
                        Triple(previous?.items.orEmpty(), true, previous?.truncated == true)
                    }
                }
            }.awaitAll()
            for ((items, failed, truncated) in results) {
                if (failed) skipped++ else scanned++
                if (truncated) hasDeep = true
                all.addAll(items)
            }
            if (scanned + skipped <= 3 || (scanned + skipped) % 15 == 0) progress(shelf())
        }
        client.checkScope()
        shelf()
    }
}
