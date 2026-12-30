package com.hqbot.android

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.util.LruCache
import java.lang.ref.WeakReference
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Base64

/** Byte-bounded LRU cache for decoded Bot portrait bitmaps (20 MB). Evicted on memory trim and account switch. */
internal object PortraitCache {
    private const val MAX_BYTES = 20 * 1024 * 1024
    private const val MAX_REF_ENTRIES = 64
    private class RefEntry(val ref: WeakReference<String>, val digest: String)

    private val bitmaps = object : LruCache<String, Bitmap>(MAX_BYTES) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount.coerceAtLeast(1)
    }
    private val keyLock = Any()
    private val refEntries = ArrayDeque<RefEntry>(MAX_REF_ENTRIES)

    private fun lookupRefLocked(data: String): String? {
        for (entry in refEntries) {
            if (entry.ref.get() === data) return entry.digest
        }
        return null
    }

    private fun rememberRefLocked(data: String, digest: String) {
        refEntries.removeAll { it.ref.get() == null || it.ref.get() === data }
        refEntries.addFirst(RefEntry(WeakReference(data), digest))
        while (refEntries.size > MAX_REF_ENTRIES) refEntries.removeLast()
    }

    private fun keyFor(data: String): String {
        synchronized(keyLock) { lookupRefLocked(data) }?.let { return it }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(data.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }
        synchronized(keyLock) { rememberRefLocked(data, digest) }
        return digest
    }

    /** Main-thread-safe O(1) lookup: checks already-mapped references only, never hashes or allocates on cache miss. */
    fun peek(data: String): Bitmap? {
        if (data.isBlank()) return null
        val digest = synchronized(keyLock) { lookupRefLocked(data) } ?: return null
        return bitmaps.get(digest)?.takeUnless { it.isRecycled }
    }

    /** Background lookup: computes content digest if needed to deduplicate across distinct String instances. */
    internal fun get(data: String): Bitmap? {
        if (data.isBlank()) return null
        return bitmaps.get(keyFor(data))?.takeUnless { it.isRecycled }
    }

    fun put(data: String, bitmap: Bitmap) {
        if (data.isBlank() || bitmap.isRecycled) return
        bitmaps.put(keyFor(data), bitmap)
    }

    fun evictAll() {
        bitmaps.evictAll()
        synchronized(keyLock) { refEntries.clear() }
    }
}

// Match BotPicture's upper bound and skip PNG copies of generated faces.
internal fun String.portraitData(allowGif: Boolean = false): Boolean {
    if (length !in 24..2_666_690) return false
    val type = take(32).substringBefore(',')
    return (type in setOf("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64") ||
        allowGif && type == "data:image/gif;base64") && getOrNull(type.length) == ','
}

internal fun mirrorPortrait(data: String): Boolean {
    val start = data.indexOf(',') + 1
    if (!data.startsWith("iVBORw0KGgo", start) || data.length < start + 32) return false
    return try {
        val header = ByteBuffer.wrap(Base64.getDecoder().decode(data.substring(start, start + 32)))
        val width = header.getInt(16)
        (width == 160 || width == 288) && width == header.getInt(20)
    } catch (_: IllegalArgumentException) { false }
}

private fun readPortrait(bytes: ByteArray, limit: Int): Bitmap? {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    if (options.outWidth !in 1..32768 || options.outHeight !in 1..32768) return null
    options.inJustDecodeBounds = false
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize.coerceAtLeast(1) > limit)
        options.inSampleSize = options.inSampleSize.coerceAtLeast(1) * 2
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

internal fun decodePortrait(data: String): Bitmap? = try {
    if (!data.portraitData(true)) null
    else PortraitCache.get(data)
        ?: readPortrait(Base64.getDecoder().decode(data.substringAfter(',')), 512)?.also { PortraitCache.put(data, it) }
} catch (_: Exception) { null }

internal fun portraitForEditing(bytes: ByteArray): FramedPortrait {
    val source = readPortrait(bytes, 1536) ?: throw GatewayError("Choose a smaller, readable photo.")
    val orientation = try {
        ExifInterface(bytes.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)
    } catch (_: Exception) { 1 }
    val transform = Matrix().apply {
        if (orientation in setOf(2, 4, 5, 7)) postScale(-1f, 1f)
        postRotate(when (orientation) { 3, 4 -> 180f; 6, 7 -> 90f; 5, 8 -> -90f; else -> 0f })
    }
    val upright = Bitmap.createBitmap(source, 0, 0, source.width, source.height, transform, true)
    if (upright !== source) source.recycle()
    return FramedPortrait(upright)
}
