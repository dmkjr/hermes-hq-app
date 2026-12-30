package com.hqbot.android

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/** A write must name the revision read from this exact profile. Never retry a failed
 * request as an unconditional write. Only an explicit conflict starts another attempt. */
internal fun metaRevision(row: JSONObject, field: String): Long {
    val versions = row.optJSONObject("ui_meta_revisions") ?: syncError()
    if (!versions.has(field)) return 0
    val revision = versions.opt(field)
    if (revision !is Number || revision.toLong() !in 0L..9007199254740990L ||
        revision.toDouble() != revision.toLong().toDouble()) syncError()
    return revision.toLong()
}

internal fun metaChange(row: JSONObject, updates: JSONObject): JSONObject {
    val name = row.text("name")
    if (name.isBlank() || row.optBoolean("read_only") || row.optBoolean("readonly") || row.optBoolean("locked") ||
        row.opt("writable") == false || updates.length() == 0) syncError()
    val versions = JSONObject()
    for (key in updates.keys()) versions.put(key, metaRevision(row, key))
    return obj("name" to name, "ui_meta" to updates, "ui_meta_expected_revisions" to versions)
}

internal fun metaAccepted(reply: JSONObject, body: JSONObject): Boolean {
    val applied = reply.child("applied")
    if (body.child("ui_meta").keys().asSequence().any { applied.child("ui_meta_conflicts").has(it) }) return false
    if (reply.opt("ok") == false || reply.opt("success") == false || applied.opt("ui_meta") != true ||
        reply.text("name").let { it.isNotBlank() && it != body.text("name") }) syncError()
    return true
}

internal suspend fun HqApi.syncPreferences(
    which: SharedDoc, base: JSONObject?, local: JSONObject,
    initialRoster: JSONObject? = null,
    check: () -> Boolean
): JSONObject {
    suspend fun guard() {
        currentCoroutineContext().ensureActive()
        if (!check()) throw GatewayError("The gateway or device settings changed. Sync again.")
    }
    repeat(4) { attempt ->
        guard()
        val roster = if (attempt == 0 && initialRoster != null) initialRoster
            else rpc("profiles.list", obj("include_sessions" to false))
        guard()
        val rows = roster.rows("profiles")
        val row = rows.singleOrNull { it.text("name") == "default" }
            ?: rows.singleOrNull { it.opt("is_default") == true } ?: syncError()
        metaRevision(row, which.key)
        val merged = which.reconcile(base, local, row.child("ui_meta").opt(which.key), timeNow())
        val update = merged.update ?: return merged.value
        if (roster.optBoolean("readonly") || roster.optBoolean("read_only") || roster.opt("writable") == false) syncError()
        val body = metaChange(row, obj(which.key to update))
        guard()
        val reply = rpc("profiles.configure", body)
        guard()
        if (metaAccepted(reply, body)) return merged.value
    }
    throw GatewayError("The shared copy changed while saving. Try again in a moment.")
}

internal class PreferenceSync(
    private val scope: CoroutineScope,
    private val gateway: suspend () -> HqApi?,
    private val current: (HqApi) -> Boolean,
    private val preferences: () -> JSONObject,
    private val store: (JSONObject) -> Unit
) {
    var busy by mutableStateOf(false)
        private set
    var status by mutableStateOf("")
        private set
    private var debounce: Job? = null
    private var again = false

    fun schedule(immediate: Boolean = false) {
        debounce?.cancel()
        if (SharedDoc.entries.none { it.enabled(preferences()) }) { status = ""; return }
        if (busy) { again = true; return }
        debounce = scope.launch {
            if (!immediate) delay(600)
            debounce = null
            if (busy) { again = true; return@launch }
            busy = true
            status = ""
            try {
                val api = gateway() ?: run { status = "Waiting for a connection."; return@launch }
                val failures = mutableListOf<String>()
                var sharedRoster: JSONObject? = null
                for (which in SharedDoc.entries) {
                    val before = preferences()
                    if (!which.enabled(before)) continue
                    val snapshot = before.child("syncBase").optJSONObject(which.field)
                    if (which == SharedDoc.FAVORITES && api.demo) continue
                    try {
                        if (!current(api) || !which.enabled(preferences())) return@launch
                        if (sharedRoster == null) {
                            sharedRoster = api.rpc("profiles.list", obj("include_sessions" to false))
                        }
                        val local = which.project(before)
                        val merged = api.syncPreferences(which, snapshot, local, sharedRoster) {
                            current(api) && which.enabled(preferences())
                        }
                        val latest = preferences()
                        if (!current(api) || !which.enabled(latest)) return@launch
                        val updated = latest.copyObject()
                        val edited = which.project(latest)
                        val adopted = if (sameJson(edited, local)) merged else {
                            again = true
                            mergeShared(local, edited, merged)
                        }
                        if (!sameJson(edited, adopted)) which.adopt(updated, adopted)
                        updated.put("syncBase", updated.child("syncBase").put(which.field, merged))
                        if (!sameJson(latest, updated)) store(updated)
                    } catch (e: Exception) {
                        if (e is CancellationException && e !is kotlinx.coroutines.TimeoutCancellationException) throw e
                        failures += which.label + " · " + e.notice()
                    }
                }
                status = if (failures.isEmpty()) "Up to date" else failures.joinToString("\n")
            } catch (e: Exception) {
                if (e is CancellationException && e !is kotlinx.coroutines.TimeoutCancellationException) throw e
                status = e.notice()
            } finally {
                busy = false
                if (again) { again = false; schedule() }
            }
        }
    }
}

@Composable internal fun SyncSettings(m: HqModel) {
    val sync = m.sync ?: return
    var review by remember { mutableStateOf<SharedDoc?>(null) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag("sync-settings")) {
        Section("Sync with this gateway")
        Text("Choose what follows you to other devices on " + m.account!!.name +
            ". Turning a category off keeps both copies.", color = muted, modifier = Modifier.padding(horizontal = 20.dp))
        if (m.engine == Engine.DEMO)
            Text("The sample gateway keeps changes in memory.", color = muted, modifier = Modifier.padding(horizontal = 20.dp))
        for (doc in SharedDoc.entries) {
            val on = doc.enabled(m.prefs)
            val toggle = { if (!sync.busy) { if (on) m.updateSet("synced", doc.field) else review = doc } }
            LinkRow(doc.label, detail = doc.detail, onClick = if (!sync.busy) toggle else null, trailing = {
                Switch(on, { toggle() }, enabled = !sync.busy)
            })
        }
        HorizontalDivider()
        if (sync.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        LinkRow(if (sync.busy) "Syncing…" else "Sync now", "gateway",
            when {
                !m.online -> "Waiting for a connection."
                m.prefs.namesOf("synced").isEmpty() -> "Select a category to sync."
                else -> sync.status
            }, if (m.online && !sync.busy && m.prefs.namesOf("synced").isNotEmpty()) ({ sync.schedule(true) }) else null)
        Text("Approvals, sign-ins, notification permissions, drafts and tab choices stay on this device.",
            color = muted, modifier = Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall)
    }
    review?.let { which ->
        Confirm("Sync " + which.label.lowercase() + "?", which.detail +
            " On first sync, lists merge and existing gateway settings take priority.", "Enable sync", { review = null }) {
            if (!sync.busy && !which.enabled(m.prefs)) m.updateSet("synced", which.field)
        }
    }
}

/** A process-local, versioned metadata store for the explicitly selected sample workspace. */
internal class SampleMeta {
    private val values = JSONObject()
    private val revisions = JSONObject()

    fun move(old: String, new: String?) {
        for (table in listOf(values, revisions)) {
            val item = table.remove(old)
            if (new != null) table.put(new, item)
        }
    }

    fun describe(profile: String, title: String, description: String) {
        val docs = values.child(profile)
        val info = docs.child("hermes-bots").put("title", title).put("description", description)
        val current = revisions.child(profile)
        values.put(profile, docs.put("hermes-bots", info))
        revisions.put(profile, current.put("hermes-bots", current.optLong("hermes-bots") + 1))
    }

    fun read(bots: List<Bot>) = obj("profiles" to JSONArray(bots.map { bot ->
        val row = bot.json()
        val meta = row.child("ui_meta")
        values.child(bot.key).let { docs -> for (key in docs.keys()) meta.put(key, docs.get(key)) }
        row.put("ui_meta_revisions", revisions.child(bot.key).copyObject())
    }))
    fun write(input: JSONObject): JSONObject {
        val owner = input.text("name")
        val changes = input.child("ui_meta")
        val current = revisions.child(owner)
        val next = values.child(owner)
        for (key in changes.keys()) {
            if (input.child("ui_meta_expected_revisions").optLong(key, -1) != current.optLong(key, 0))
                return obj("applied" to obj("ui_meta_conflicts" to obj(key to true)))
        }
        for (key in changes.keys()) {
            next.put(key, changes.opt(key))
            current.put(key, current.optLong(key) + 1)
        }
        values.put(owner, next)
        revisions.put(owner, current)
        return obj("ok" to true, "applied" to obj("ui_meta" to true, "ui_meta_revisions" to current.copyObject()))
    }
}
