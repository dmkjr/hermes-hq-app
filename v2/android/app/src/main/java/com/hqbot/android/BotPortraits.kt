package com.hqbot.android

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONObject
import java.text.Normalizer

internal fun Bot.localLook() = obj("name" to name.trim(), "color" to color, "form" to form,
    "section" to section.trim(), "accentDot" to portrait().dot, "photo" to photo, "seed" to portrait().seed, "design" to faceStyle.record())

private fun sectionId(text: String) = Normalizer.normalize(text, Normalizer.Form.NFKD).lowercase()
    .replace(Regex("[\\u0300-\\u036f]"), "").replace(Regex("[^a-z0-9]+"), "-").take(48).trim('-').ifBlank { text }

private fun faceConflict(): Nothing = throw GatewayError("This Bot changed on another device. Refresh Bots before saving.", 409)

internal data class AppearanceWrite(val body: JSONObject, val asset: JSONObject?)

internal fun Portrait.sharedHead() = obj(
    "v" to 6, "theme" to style.theme, "form" to form, "color" to tone, "seed" to seed,
    "accentDot" to dot, "eyes" to true, "tile" to style.tile, "look" to "slits", "mouth" to "none",
    "specs" to "none", "hat" to "none", "blush" to false,
).apply {
    val design = style.record()
    for (field in design.keys()) put(field, design.get(field))
}

internal fun appearanceWrite(row: JSONObject, before: Bot, after: Bot): AppearanceWrite {
    val handle = before.key
    if (after.key != handle || row.text("name") != handle || before.profileRevision < 0 || before.headRevision < 0 ||
        before.profileRevision != metaRevision(row, "hermes-bots") || before.headRevision != metaRevision(row, "dispatch-head") ||
        before.hasAvatar != row.optBoolean("has_avatar")) faceConflict()
    if (after.name.trim().length !in 1..80 || after.section.trim().length > 60)
        throw GatewayError("Choose a name up to 80 characters and a section up to 60.")
    val original = row.child("ui_meta")
    val identity = original.child("hermes-bots").copyObject()
    val updates = obj("hermes-bots" to identity)
    val edited = after.portrait()
    val faceChanged = before.portrait() != edited || before.photo.isNotEmpty() && after.photo.isEmpty()
    if (after.name.trim() != before.name) identity.put("title", after.name.trim())
    if (after.section.trim() != before.section) {
        val section = after.section.trim().ifEmpty { "Unassigned" }
        if (identity.text("sectionId") == com.hqbot.android.botsections.PINNED_SECTION) {
            identity.put("pinnedFrom", if (after.section.isBlank()) JSONObject.NULL else
                obj("id" to sectionId(section), "name" to section))
            if (before.pinned) identity.put("pinned", true)
        } else identity.put("sectionName", section).put("sectionId", sectionId(section))
    }
    if (faceChanged) {
        if (edited.tone !in edited.style.tones() && (edited.style.hq || edited.tone !in FaceOptions.colors)) throw GatewayError("Choose an HQ color to save this design.")
        val head = original.child("dispatch-head").copyObject()
        val fields = edited.sharedHead()
        for (field in fields.keys()) head.put(field, fields.get(field))
        updates.put("dispatch-head", head)
        original.optJSONObject("hq-bot")?.copyObject()?.let { legacy ->
            legacy.remove("shape")
            legacy.remove("shapeHeadRevision")
            updates.put("hq-bot", if (legacy.length() == 0) JSONObject.NULL else legacy)
        }
        identity.put("imageKind", "shape")
    }
    val photoChange = before.photo != after.photo || (faceChanged && before.hasAvatar && after.photo.isEmpty())
    val asset = if (photoChange) {
        val photo = after.photo
        if (photo.isNotEmpty() && (!photo.portraitData() || mirrorPortrait(photo) ||
                photo.substringAfter(',').any { it !in 'A'..'Z' && it !in 'a'..'z' && it !in '0'..'9' && it !in "+/=" }))
            throw GatewayError("Choose a smaller photo for this Bot.")
        identity.put("imageKind", if (photo.isEmpty()) "shape" else "photo").put("custom", true)
        obj("name" to handle, "asset" to "avatar", "data" to photo.ifEmpty { null }, "clear" to true.takeIf { photo.isEmpty() })
    } else null
    return AppearanceWrite(metaChange(row, updates), asset)
}

internal data class AvatarCacheKey(
    val accountId: String,
    val botKey: String,
    val headRevision: Long,
    val profileRevision: Long,
)

/** Bounded per-account cache for Bot avatar assets keyed by revision to avoid redundant WS transfers. */
internal class AvatarRevisionCache(private val maxEntries: Int = 64) {
    private val entries = LinkedHashMap<AvatarCacheKey, String>(32, 0.75f, true)

    @Synchronized
    fun get(key: AvatarCacheKey): String? = entries[key]

    @Synchronized
    fun put(key: AvatarCacheKey, photo: String) {
        entries[key] = photo
        while (entries.size > maxEntries) {
            val eldest = entries.keys.firstOrNull() ?: break
            entries.remove(eldest)
        }
    }

    @Synchronized
    fun clearAccount(accountId: String) {
        entries.keys.removeAll { it.accountId == accountId }
    }

    @Synchronized
    fun clear() = entries.clear()
}

internal suspend fun HqApi.readAvatar(key: String): String {
    val response = rpc("profiles.get_asset", obj("name" to key, "asset" to "avatar"))
    if (response.text("name").let { it.isNotBlank() && it != key } || response.opt("found") != true) return ""
    return response.text("data").takeIf { it.portraitData(true) && !mirrorPortrait(it) }.orEmpty()
}

/** Two distinct writes. Never clear the existing asset after a declined edit or replay either call on disconnect. */
internal suspend fun HqApi.shareAppearance(before: Bot, after: Bot, current: () -> Boolean) {
    suspend fun guard() {
        currentCoroutineContext().ensureActive()
        if (!current()) throw statusError(409)
    }
    if (readOnly) throw GatewayError("This gateway is read-only. Save the design on this device.")
    guard()
    val row = rpc("profiles.list", obj("include_sessions" to false))
        .rows("profiles").singleOrNull { it.text("name") == before.key } ?: faceConflict()
    val update = appearanceWrite(row, before, after)
    guard()
    if (before.hasAvatar && update.asset != null) {
        if (readAvatar(before.key) != before.photo) faceConflict()
        guard()
    }
    val reply = rpc("profiles.configure", update.body)
    if (!metaAccepted(reply, update.body)) faceConflict()
    update.asset?.let { asset ->
        guard()
        try {
            val ack = rpc("profiles.set_asset", asset)
            if (ack.opt("ok") != true || ack.text("name").let { it.isNotBlank() && it != before.key })
                throw GatewayError()
            guard()
            val readback = rpc("profiles.get_asset", obj("name" to before.key, "asset" to "avatar"))
            if (readback.text("name").let { it.isNotBlank() && it != before.key } ||
                readback.opt("found") != after.photo.isNotEmpty() ||
                after.photo.isNotEmpty() && readback.text("data") != after.photo) throw GatewayError()
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { throw GatewayError("The design was saved, but the picture wasn’t confirmed. Refresh before trying again.") }
    }
}
