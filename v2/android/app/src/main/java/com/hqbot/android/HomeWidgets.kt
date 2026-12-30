package com.hqbot.android

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Date

private fun WidgetKind.provider(context: Context) = ComponentName(context,
    if (this == WidgetKind.Tasks) HqTasksWidget::class.java else HqTileWidget::class.java)

class HqTasksWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) =
        LauncherWidgets.refresh(context, WidgetKind.Tasks, appWidgetIds)
}

class HqTileWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) =
        LauncherWidgets.refresh(context, WidgetKind.Tile, appWidgetIds)
}

internal fun pinSummary(context: Context, kind: WidgetKind): Boolean = runCatching {
    val manager = AppWidgetManager.getInstance(context)
    manager.isRequestPinAppWidgetSupported && manager.requestPinAppWidget(kind.provider(context), null, null)
}.getOrDefault(false)

internal fun WidgetFrame.art(): Bitmap? {
    val data = image
    if (data != null) {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        if (bounds.outWidth !in 1..32768 || bounds.outHeight !in 1..32768) return null
        val options = BitmapFactory.Options().apply {
            inSampleSize = 1
            while (maxOf(bounds.outHeight, bounds.outWidth) > 400 * inSampleSize) inSampleSize *= 2
        }
        return BitmapFactory.decodeByteArray(data, 0, data.size, options)
    }
    if (chart.size < 2) return null
    val min = chart.min()
    val span = (chart.max() - min).takeIf { it.isFinite() && it > 0 } ?: 1.0
    val path = Path()
    for ((index, point) in chart.withIndex()) {
        val x = 5f + 470f * index / chart.lastIndex
        val y = 102f - ((point - min) / span).coerceIn(0.0, 1.0).toFloat() * 90f
        if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        color = 0xffbcb0ff.toInt()
        strokeWidth = 5f
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }
    return Bitmap.createBitmap(480, 112, Bitmap.Config.ARGB_8888).also { Canvas(it).drawPath(path, paint) }
}

internal fun summaryIntent(context: Context, link: String) = Intent(context, MainActivity::class.java)
    .setAction(ACTION_START).setData(Uri.parse("hq-local://widget/" + link))
    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

internal fun summaryViews(context: Context, kind: WidgetKind, frame: WidgetFrame?, bitmap: Bitmap?): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.hq_summary)
    fun action(target: Int, link: String) {
        val pending = PendingIntent.getActivity(context, target, summaryIntent(context, link),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        views.setOnClickPendingIntent(target, pending)
    }
    views.setTextViewText(R.id.widget_heading, frame?.title ?: kind.nameOnHome)
    val updated = if (frame == null) context.getString(R.string.widget_setup) else
        frame.detail + "  ·  " + android.text.format.DateFormat.getTimeFormat(context).format(Date(frame.checked))
    views.setTextViewText(R.id.widget_info, updated)
    action(R.id.widget_body, frame?.link ?: "setup")
    // ImageView.setImageBitmap(null) can leave a BitmapDrawable on a recycled launcher view.
    if (bitmap == null) views.setImageViewIcon(R.id.widget_art, null)
    else views.setImageViewBitmap(R.id.widget_art, bitmap)
    views.setViewVisibility(R.id.widget_art, if (bitmap != null) View.VISIBLE else View.GONE)
    listOf(R.id.widget_line1, R.id.widget_line2, R.id.widget_line3).forEachIndexed { index, id ->
        val line = frame?.lines?.getOrNull(index)?.takeIf { bitmap == null || index == 0 }
        views.setViewVisibility(id, if (line != null) View.VISIBLE else View.GONE)
        views.setTextViewText(id, if (line == null) "" else (if (kind == WidgetKind.Tasks) "○  " else "") + line.label)
        action(id, line?.link ?: "setup")
    }
    return views
}

// No private launcher index on disk. An update after process death shows the generic face until
// the signed-in app has confirmed the source. Replacement always sets every field, including hidden rows.
internal object LauncherWidgets {
    private class Last(val view: RemoteViews, val at: Long)
    private val last = mutableMapOf<WidgetKind, Last>()

    fun refresh(context: Context, kind: WidgetKind, ids: IntArray? = null) {
        runCatching {
            val manager = AppWidgetManager.getInstance(context)
            val selected = ids ?: manager.getAppWidgetIds(kind.provider(context))
            if (selected.isEmpty()) return@runCatching
            val saved = last[kind]?.takeIf { System.currentTimeMillis() - it.at in 0L..3600000L }
            if (saved == null) last.remove(kind)
            val empty = summaryViews(context, kind, null, null)
            try { manager.updateAppWidget(selected, saved?.view ?: empty) }
            catch (_: RuntimeException) { last.remove(kind); manager.updateAppWidget(selected, empty) }
        }
    }

    fun clear(context: Context, kind: WidgetKind? = null) {
        for (type in WidgetKind.entries) if (kind == null || type == kind) {
            last.remove(type)
            refresh(context, type)
        }
    }

    fun display(context: Context, frame: WidgetFrame, art: Bitmap?) {
        val views = summaryViews(context, frame.kind, frame, art)
        last[frame.kind] = Last(views, frame.checked)
        refresh(context, frame.kind)
    }
}

@Composable internal fun PublishWidgetSummaries(m: HqModel) {
    val context = LocalContext.current.applicationContext
    val accountId = m.account?.key
    val library = m.prefs.child("library")
    for (kind in WidgetKind.entries) key(kind) {
        val choice = WidgetChoice.from(m.prefs, kind)
        val active = m.online && accountId != null && m.engine == Engine.HERMES && !m.switching &&
            m.pages.any { it.id == kind.route }
        val libraryState = if (kind == WidgetKind.Tile) m.prefs.optJSONObject("library") else null
        LaunchedEffect(choice, accountId, active, libraryState) {
            // Replace any image from the old scope before waiting for the new request.
            LauncherWidgets.clear(context, kind)
        }
        val atHome = m.nav.page == kind.route
        val pauseForTileRun = kind == WidgetKind.Tile && m.chat?.running == true
        LaunchedEffect(choice, accountId, m.workEpoch, active, m.inForeground, libraryState, atHome, pauseForTileRun) {
            if (!active || choice == null || !m.inForeground || pauseForTileRun) return@LaunchedEffect
            if (!atHome) delay(450)
            while (m.account?.key == accountId && m.online && m.inForeground) {
                val transport = m.workspaceApi() ?: break
                val version = if (kind == WidgetKind.Tasks) m.deadlineRevision else m.widgetRevision.toLong()
                val result = try {
                    withTimeoutOrNull(15_000) {
                        if (kind == WidgetKind.Tasks) {
                            val snap = m.planHub.read(transport, minRevision = version)
                            withContext(Dispatchers.Default) {
                                val frame = snap.taskFrame(transport.accountId, choice)
                                frame to frame.art()
                            }
                        } else {
                            withContext(Dispatchers.IO) {
                                val frame = widgetFrame(transport, library, choice)
                                frame to frame.art()
                            }
                        }
                    }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { null }
                currentCoroutineContext().ensureActive()
                if (!m.currentGateway(transport) || m.switching || !m.inForeground ||
                    WidgetChoice.from(m.prefs, kind) != choice || m.pages.none { it.id == kind.route }) return@LaunchedEffect
                if (result == null || result.first.image != null && result.second == null) LauncherWidgets.clear(context, kind)
                else LauncherWidgets.display(context, result.first, result.second)
                val settled = if (kind == WidgetKind.Tasks) maxOf(version, m.planHub.cachedRevision(transport.accountId)) else version
                withTimeoutOrNull(60_000) {
                    snapshotFlow {
                        if (kind == WidgetKind.Tasks) m.deadlineRevision else m.widgetRevision.toLong()
                    }.first { it != settled }
                }
            }
        }
    }
}
