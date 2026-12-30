package com.hqbot.android

import android.content.ComponentCallbacks2
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.LruCache
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.hqbot.android.library.ArtifactIndexStore
import com.hqbot.android.projects.ProjectDirectoryCache
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import org.json.JSONArray
import kotlin.math.hypot
import kotlin.math.pow

internal val LocalRowSpacing = staticCompositionLocalOf { RowSpacing.Standard }
internal val LocalActivityRing = staticCompositionLocalOf { true }
internal val LocalScreenCard = staticCompositionLocalOf { Color.Unspecified }
internal val LocalChatPaint = staticCompositionLocalOf<BubblePaint?> { null }
internal val LocalChatLook = staticCompositionLocalOf { Backdrop("none", 30) }
internal val LocalBackgroundArt = staticCompositionLocalOf<List<BackdropPreset>> { emptyList() }

@Composable
internal fun ActivityFace(bot: Bot, working: Boolean, size: Dp = 48.dp, modifier: Modifier = Modifier) {
    val framed = if (working && LocalActivityRing.current) modifier.border(2.dp, accent, CircleShape) else modifier
    val label = bot.activity.faceLabel.ifBlank { if (working) "Working" else "" }
    Face(bot, size, if (label.isNotEmpty()) framed.semantics { stateDescription = label } else framed)
}

private val defaultBackdropPresets = listOf(
    BackdropPreset("glow", "Theme Glow", "Classic"),
    BackdropPreset("solidTint", "Theme Tint", "Solids"),
)

@Volatile private var cachedBackdropPresets: List<BackdropPreset>? = null

internal object BackdropCache {
    private class Flight(val generation: Long, val deferred: Deferred<Bitmap?>, var readers: Int = 0)

    val previews = object : LruCache<String, Bitmap>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.allocationByteCount.coerceAtLeast(1)
    }
    val fullSize = LruCache<String, Bitmap>(3)
    private val accountLock = Any()
    private val flightLock = Any()
    private val flightScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val inFlight = HashMap<String, Flight>()
    private var generation = 0L
    private var lastAccount: String? = null

    fun onAccountActive(accountKey: String?) {
        val prev = synchronized(accountLock) {
            val before = lastAccount
            lastAccount = accountKey
            before
        }
        if (accountKey == null) {
            evictFullAndCancelFlights()
            PortraitCache.evictAll()
            ProjectDirectoryCache.clearAll()
            ArtifactIndexStore.clearAll()
            GatewayRoomsCache.invalidate(null)
        } else if (prev != null && prev != accountKey) {
            evictFullAndCancelFlights()
            PortraitCache.evictAll()
            ProjectDirectoryCache.clearExcept(accountKey)
            ArtifactIndexStore.clearExceptAccount(accountKey)
            GatewayRoomsCache.invalidateExcept(accountKey)
        }
    }

    private fun evictFullAndCancelFlights() {
        fullSize.evictAll()
        synchronized(flightLock) {
            generation++
            val iter = inFlight.entries.iterator()
            while (iter.hasNext()) {
                val (_, flight) = iter.next()
                iter.remove()
                flight.deferred.cancel()
            }
        }
    }

    suspend fun getOrLoadFull(key: String, loader: suspend () -> Bitmap?): Bitmap? {
        fullSize.get(key)?.takeUnless { it.isRecycled }?.let { return it }
        val flight = synchronized(flightLock) {
            fullSize.get(key)?.takeUnless { it.isRecycled }?.let { return it }
            val gen = generation
            val existing = inFlight[key]
            val target = if (existing != null && existing.generation == gen &&
                !existing.deferred.isCancelled && !existing.deferred.isCompleted
            ) {
                existing
            } else {
                val deferred = flightScope.async(start = CoroutineStart.LAZY) {
                    val decoded = loader()
                    if (decoded != null && !decoded.isRecycled) {
                        synchronized(flightLock) {
                            if (generation == gen) fullSize.put(key, decoded)
                        }
                    }
                    decoded
                }
                Flight(gen, deferred).also { inFlight[key] = it }
            }
            target.readers++
            target
        }
        return try {
            flight.deferred.await()
        } finally {
            synchronized(flightLock) {
                flight.readers--
                if (flight.readers <= 0 && inFlight[key] === flight) {
                    inFlight.remove(key)
                    if (!flight.deferred.isCompleted) flight.deferred.cancel()
                }
            }
        }
    }

    fun evictAll() {
        evictFullAndCancelFlights()
        previews.evictAll()
    }
}

@Composable
internal fun WithAppearance(m: HqModel, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val assets = context.assets
    val catalog by produceState(cachedBackdropPresets ?: defaultBackdropPresets, assets) {
        if (cachedBackdropPresets == null) {
            val loaded = withContext(Dispatchers.IO) {
                try {
                    val text = assets.open("backdrops/presets.json").bufferedReader().use { it.readText() }
                    BackdropPreset.read(JSONArray(text))
                } catch (_: Exception) {
                    defaultBackdropPresets
                }
            }
            cachedBackdropPresets = loaded
            value = loaded
        }
    }
    val accountKey = m.account?.key
    LaunchedEffect(accountKey) {
        BackdropCache.onAccountActive(accountKey)
    }
    DisposableEffect(context) {
        val app = context.applicationContext ?: context
        val callbacks = object : ComponentCallbacks2 {
            override fun onConfigurationChanged(newConfig: Configuration) = Unit
            @Deprecated("Deprecated in Java")
            override fun onLowMemory() {
                BackdropCache.evictAll()
                PortraitCache.evictAll()
            }
            override fun onTrimMemory(level: Int) {
                if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
                    BackdropCache.fullSize.evictAll()
                }
                if (level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND) {
                    BackdropCache.previews.evictAll()
                    PortraitCache.evictAll()
                }
            }
        }
        app.registerComponentCallbacks(callbacks)
        onDispose {
            app.unregisterComponentCallbacks(callbacks)
            if (m.account == null) BackdropCache.onAccountActive(null)
        }
    }
    val chat = m.selected?.key.orEmpty()
    val app = remember(m.prefs) { Backdrop.read(m.prefs, BackgroundPlace.APP) }
    val conversation = remember(m.prefs, chat) { m.prefs.resolvedBackdrop(BackgroundPlace.THREAD, chat) }
    val high = m.prefs.optBoolean("contrast")
    val bot = m.bot?.withAppearance(m.prefs)
    val palette = LocalSkin.current
    val bubble = remember(m.prefs, chat, bot?.key, bot?.color, bot?.form, palette, conversation.bubble, high) {
        val choice = m.prefs.messageColor(bot?.key.orEmpty(), chat, conversation.bubble)
        bubblePaint(choice, bot?.portrait()?.tone.orEmpty(), palette, high)
    }
    val applyApp = app.active && m.nav.page !in setOf("conversation", "call", "attachment", "terminal",
        "watch-browser", "watch-computer", "browser", "phone-calls")
    val fill = if (applyApp) cardSurface(app.cards, high) else Color.Unspecified
    CompositionLocalProvider(LocalBackgroundArt provides catalog, LocalRowSpacing provides RowSpacing.read(m.prefs),
        LocalStillFaces provides m.prefs.optBoolean("reduceMotion"),
        LocalActivityRing provides m.prefs.optBoolean(ACTIVITY_RING, true), LocalChatLook provides conversation, LocalChatPaint provides bubble,
        LocalScreenCard provides fill) {
        Box(Modifier.fillMaxSize()) {
            if (applyApp) {
                BackgroundArt(m, app, Modifier.matchParentSize())
                // Some plugin pages contain their own transparent text and dividers.
                val wash = if (high) .91f else if (app.cards == CardLook.Off) .80f else .60f
                Box(Modifier.matchParentSize().background(MaterialTheme.colorScheme.surface.copy(alpha = wash)))
            }
            content()
        }
    }
}

@Composable
internal fun Modifier.screenCard(): Modifier {
    val fill = LocalScreenCard.current
    return if (fill == Color.Unspecified) this else padding(horizontal = 10.dp, vertical = 2.dp)
        .background(fill, RoundedCornerShape(16.dp))
}

@Composable
internal fun cardSurface(style: CardLook, high: Boolean): Color {
    val ground = MaterialTheme.colorScheme.surface
    if (high) return ground
    return when (style) {
        CardLook.Off -> Color.Unspecified
        CardLook.Tinted -> lerp(ground, accent, if (darkMode) .16f else .07f).copy(alpha = .88f)
        CardLook.Glass -> ground.copy(alpha = .68f)
        CardLook.Solid -> ground
    }
}

private fun rgb(value: String) = Color(0xff000000.toInt() or value.toInt(16))

/** Match the native preset's perceptual lightness range and chroma ceiling in both appearances. */
internal fun adaptedPigment(rgb: Color, dark: Boolean, tint: Boolean): Color {
    val lab = rgb.convert(ColorSpaces.Oklab)
    val lightness = lab.red.coerceIn(0f, 1f)
    val l = when {
        tint -> if (dark) .33f else .78f
        dark -> .16f + .22f * lightness.pow(.45f)
        else -> .72f + .16f * lightness
    }
    val chroma = hypot(lab.green, lab.blue)
    val scale = if (chroma <= .0001f) 0f else minOf(1f, (if (tint) .085f else .092f) / chroma)
    return Color(l, lab.green * scale, lab.blue * scale, 1f, ColorSpaces.Oklab).convert(ColorSpaces.Srgb)
}

private suspend fun readBitmap(raw: ByteArray, edge: Int): Bitmap? = withContext(Dispatchers.Default) {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(raw, 0, raw.size, options)
    val longest = maxOf(options.outWidth, options.outHeight)
    if (longest !in 1..4096) return@withContext null
    options.inSampleSize = 1
    while (longest / options.inSampleSize >= edge * 2) options.inSampleSize *= 2
    options.inJustDecodeBounds = false
    BitmapFactory.decodeByteArray(raw, 0, raw.size, options)
}

@Composable
private fun Picture(m: HqModel, picture: Backdrop, dark: Boolean, picked: ByteArray?, modifier: Modifier, thumbnail: Boolean) {
    val assets = LocalContext.current.assets
    val owner = m.account?.key ?: return
    val source = picture.source
    val key = source + if (dark) "_dark.jpg" else "_light.jpg"
    val blur = picture.blur && !thumbnail
    val soft = blur && Build.VERSION.SDK_INT < 31
    val edge = if (soft) 36 else if (thumbnail) 240 else if (blur) 720 else 2560
    val thumbKey = if (thumbnail && source != "photo") key else null
    val fullKey = if (!thumbnail && picked == null) {
        if (source == "photo") "$owner|photo|${picture.photo}|$edge" else "asset|$key|$edge"
    } else null
    val image = key(owner, key, picture.photo, edge, picked) {
        val initial = when {
            thumbKey != null -> BackdropCache.previews.get(thumbKey)?.takeUnless { it.isRecycled }
            fullKey != null -> BackdropCache.fullSize.get(fullKey)?.takeUnless { it.isRecycled }
            else -> null
        }
        produceState(initial) {
            if (value != null) return@produceState
            try {
                suspend fun loadFresh(): Bitmap? {
                    val data = if (source == "photo") picked ?: m.backgroundPhoto(owner, picture.photo)
                    else withContext(Dispatchers.IO) { assets.open("backdrops/" + key).use { it.readBytes() } }
                    return data?.let { readBitmap(it, edge) }
                }
                val decoded = if (fullKey != null) {
                    BackdropCache.getOrLoadFull(fullKey, ::loadFresh)
                } else {
                    loadFresh()?.also { if (thumbKey != null) BackdropCache.previews.put(thumbKey, it) }
                }
                value = decoded
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { value = null }
        }.value
    }
    image?.let {
        Image(it.asImageBitmap(), null, if (blur && !soft) modifier.blur(18.dp) else modifier,
            contentScale = ContentScale.Crop, filterQuality = if (soft) FilterQuality.High else FilterQuality.Low)
    }
}

@Composable
internal fun BackgroundArt(m: HqModel, picture: Backdrop, modifier: Modifier, picked: ByteArray? = null,
                           thumbnail: Boolean = false) {
    val dark = darkMode
    val tint = accent
    val base = MaterialTheme.colorScheme.surface
    val item = LocalBackgroundArt.current.firstOrNull { it.id == picture.source }
    Box(modifier.clipToBounds().background(base)) {
        val image = Modifier.matchParentSize()
        when {
            picture.source == "glow" -> Glow(image, dark, tint)
            picture.solid -> {
                val pigment = remember(item, dark, tint, picture.color) {
                    when {
                        picture.source == "color" && washColor(picture.color) != null -> adaptedPigment(rgb(picture.color), dark, false)
                        item?.pigment(dark) != null -> rgb(requireNotNull(item.pigment(dark)))
                        else -> adaptedPigment(tint, dark, true)
                    }
                }
                val top = lerp(pigment, Color.White, if (dark) .08f else .24f)
                val bottom = lerp(pigment, if (dark) Color.Black else Color(0xFF12161E), if (dark) .22f else .08f)
                Box(image.background(Brush.verticalGradient(0f to top, .45f to pigment, 1f to bottom)))
            }
            picture.source == "photo" || item != null -> Picture(m, picture, dark, picked, image, thumbnail)
        }
        if (picture.active && !thumbnail && picture.wash > 0)
            Box(image.background(base.copy(alpha = picture.wash / 100f)))
    }
}

@Composable
private fun Glow(modifier: Modifier, dark: Boolean, accent: Color) {
    val partner = remember(accent) {
        val hsv = FloatArray(3)
        android.graphics.Color.colorToHSV(accent.toArgb(), hsv)
        hsv[0] = (hsv[0] + 48f) % 360f
        Color(android.graphics.Color.HSVToColor(hsv))
    }
    val ground = if (dark) listOf(Color(0xFF1C1D22), Color(0xFF0E0E12))
        else listOf(Color(0xFFF2F1EC), Color(0xFFE7E4DA))
    Canvas(modifier) {
        drawRect(Brush.verticalGradient(ground))
        val unit = size.minDimension
        if (unit <= 0f) return@Canvas
        val a = Offset(unit * .28f, unit * .4f)
        val b = Offset(size.width - unit * .22f, size.height - unit * .48f)
        fun blob(point: Offset, radius: Float, color: Color, opacity: Float) {
            drawRect(Brush.radialGradient(listOf(color.copy(alpha = opacity), color.copy(alpha = 0f)),
                center = point, radius = radius * unit), blendMode = if (dark) BlendMode.Screen else BlendMode.SrcOver)
        }
        blob(a, if (dark) 1.35f else 1.30f, accent, if (dark) .46f else .26f)
        blob(a, .55f, accent, if (dark) .85f else .55f)
        blob(b, if (dark) 1.15f else 1.10f, partner, if (dark) .36f else .20f)
        blob(b, .48f, partner, if (dark) .70f else .46f)
    }
}
