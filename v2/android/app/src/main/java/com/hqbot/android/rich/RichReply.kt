package com.hqbot.android.rich

import android.graphics.Canvas
import android.graphics.Paint
import android.os.Build
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.text.style.ReplacementSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.view.View
import android.widget.TextView
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.Markwon
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/** The caller owns the Bot, message identity and local composer. Only completed Bot replies enter here. */
@Composable
internal fun RichReply(
    text: String,
    color: Color,
    markdown: @Composable (String) -> Unit,
    onDraft: (String) -> Unit,
) {
    key(text) {
        val pieces = if (text.length in 16_385..ReplyParser.maxLength) {
            val loaded by produceState<List<ReplyPiece>?>(null, text) {
                value = withContext(Dispatchers.Default) { ReplyParser.parse(text) }
            }
            loaded
        } else remember(text) { ReplyParser.parse(text) }
        when {
            pieces == null -> Text("Preparing reply…", color = color, style = MaterialTheme.typography.bodySmall)
            pieces.size == 1 && pieces.first() is ReplyPiece.Markdown -> markdown(text)
            else -> Column {
                for (piece in pieces) when (piece) {
                    is ReplyPiece.Markdown -> if (piece.source.isBlank()) {
                        val lines = piece.source.count { it == '\n' }
                        if (lines > 0) Spacer(Modifier.height((lines.coerceAtMost(8) * 14).dp))
                    } else markdown(piece.source)
                    is ReplyPiece.Inline -> InlineParagraph(piece, color, onDraft)
                    is ReplyPiece.Equation -> DisplayEquation(piece, color, onDraft)
                    is ReplyPiece.Grid -> TableCard(piece.table, onDraft)
                    is ReplyPiece.Diagram -> DiagramCard(piece, onDraft)
                    is ReplyPiece.Source -> SourceCard(piece.source, piece.label)
                }
            }
        }
    }
}

private data class InlineMarkwonKey(val appIdentity: Int, val densityDpi: Int)

private val inlineMarkwonCache = android.util.LruCache<InlineMarkwonKey, Markwon>(4)

internal fun cachedInlineMarkwon(context: android.content.Context): Markwon {
    val appContext = context.applicationContext ?: context
    val key = InlineMarkwonKey(System.identityHashCode(appContext), appContext.resources.configuration.densityDpi)
    return synchronized(inlineMarkwonCache) {
        inlineMarkwonCache.get(key) ?: Markwon.builder(appContext)
            .usePlugin(StrikethroughPlugin.create()).build()
            .also { inlineMarkwonCache.put(key, it) }
    }
}

/** Render one mixed paragraph through inert Markwon. Substituting before parsing keeps TeX out of Markdown. */
@Composable
private fun InlineParagraph(piece: ReplyPiece.Inline, color: Color, onDraft: (String) -> Unit) {
    val context = LocalContext.current
    val parser = remember(context) { cachedInlineMarkwon(context) }
    val textColor = if (color == Color.Unspecified) MaterialTheme.colorScheme.onSurface else color
    val palette = scenePalette(textColor)
    val body = MaterialTheme.typography.bodyLarge
    val density = LocalDensity.current
    val face = com.hqbot.android.bodyTypeface()
    val px = with(density) { if (body.fontSize.isSp) body.fontSize.toPx() else 16.sp.toPx() }
    var selected by remember(piece) { mutableStateOf<ReplyFigure?>(null) }
    val visuals = if (piece.formulas.sumOf { it.tex.length } > 640) {
        val result by produceState<List<ReplyFigure?>?>(null, piece) {
            value = withContext(Dispatchers.Default) { prepareFormulas(piece) }
        }
        result
    } else remember(piece) { prepareFormulas(piece) }
    if (visuals == null) {
        Text("Preparing formulas…", color = textColor, style = MaterialTheme.typography.bodySmall)
        return
    }
    BoxWithConstraints {
        val available = with(density) { maxWidth.toPx() }.coerceAtLeast(1f)
        val prepared = remember(piece, parser, visuals, px, available, palette) {
            styledParagraph(parser, piece, visuals, available, palette) { selected = it }
        }
        AndroidView(factory = { ctx ->
            TextView(ctx).apply {
                setPadding(0, 0, 0, 0)
                includeFontPadding = false
                setLineSpacing(0f, 1.12f)
                autoLinkMask = 0
                highlightColor = android.graphics.Color.TRANSPARENT
                movementMethod = LinkMovementMethod.getInstance()
            }
        }, update = { view ->
            view.typeface = face
            view.setTextColor(textColor.toArgb())
            view.setTextSize(TypedValue.COMPLEX_UNIT_PX, px)
            if (view.tag !== prepared) {
                view.text = prepared
                view.tag = prepared
            }
        })
    }
    selected?.let { FigureViewer(it, false, { selected = null }, onDraft) }
}

private fun prepareFormulas(piece: ReplyPiece.Inline): List<ReplyFigure?> {
    val widths = AndroidWidths()
    return piece.formulas.map { formula ->
        Typesetter.set(formula.tex, formula.display, widths)?.let {
            ReplyFigure("Formula", formula.tex, "Formula. ${formula.tex}", it, true)
        }
    }
}

private fun styledParagraph(
    markdown: Markwon, piece: ReplyPiece.Inline, figures: List<ReplyFigure?>, available: Float,
    palette: ScenePalette, show: (ReplyFigure) -> Unit,
): SpannableStringBuilder {
    val spans = piece.formulas
    val open = '\uE000'
    val close = '\uE001'
    fun marker(i: Int) = "$open$i$close"
    val canPrepare = piece.source.length <= 32_768 && open !in piece.source && close !in piece.source
    val marked = if (canPrepare) buildString {
        var from = 0
        spans.forEachIndexed { index, span ->
            append(piece.source, from, span.start)
            append(marker(index))
            from = span.end
        }
        append(piece.source, from, piece.source.length)
    } else null
    val parsed = if (marked != null) {
        try { SpannableStringBuilder(markdown.toMarkdown(marked)) }
        catch (_: RuntimeException) { null }
    } else null
    // Entity escapes can generate private characters. Verify cardinality and order or use exact source offsets.
    val offsets = IntArray(spans.size)
    val decoded = parsed?.toString().orEmpty()
    val valid = parsed != null && decoded.count { it == open } == spans.size && decoded.count { it == close } == spans.size &&
        spans.indices.all { i ->
            val at = decoded.indexOf(marker(i), if (i == 0) 0 else offsets[i - 1] + 1)
            offsets[i] = at
            at >= 0
        }
    val result = if (valid) checkNotNull(parsed) else SpannableStringBuilder(piece.source)
    // Do not install any of Markwon's image loaders or link movement hooks on Bot-supplied content.
    for (span in result.getSpans(0, result.length, ClickableSpan::class.java)) result.removeSpan(span)
    for (span in result.getSpans(0, result.length, ReplacementSpan::class.java)) result.removeSpan(span)
    val painter = VectorPainter(palette)
    val flags = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
    for (i in spans.indices.reversed()) {
        val span = spans[i]
        val figure = figures[i]
        val raw = piece.source.substring(span.start, span.end)
        // A ReplacementSpan crossing a paragraph boundary is drawn once per line by TextView.
        // Keep its accessible text on one line and keep the complete TeX in the figure's source.
        val written = if (figure == null) raw else raw.replace('\n', ' ').replace('\r', ' ')
        val from = if (valid) offsets[i] else span.start
        val to = from + written.length
        if (valid) result.replace(from, from + marker(i).length, written)
        else if (written != raw) result.replace(from, span.end, written)
        if (figure == null) {
            result.setSpan(TypefaceSpan("monospace"), from, to, flags)
        } else {
            result.setSpan(FormulaRun(figure, available, painter), from, to, flags)
            result.setSpan(object : ClickableSpan() {
                override fun onClick(widget: View) = show(figure)
                override fun updateDrawState(ds: TextPaint) { ds.isUnderlineText = false }
            }, from, to, flags)
        }
    }
    return result
}

private class FormulaRun(
    private val figure: ReplyFigure, private val available: Float, private val painter: VectorPainter,
) : ReplacementSpan() {
    private val scene get() = figure.scene
    init {
        if (Build.VERSION.SDK_INT >= 30) contentDescription = figure.description
    }
    private fun scale(paint: Paint) = minOf(paint.textSize / Typesetter.EM, paint.textSize * 2.45f / scene.height,
        (available - 2f).coerceAtLeast(1f) / scene.width)
    override fun getSize(paint: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
        val ratio = scale(paint)
        if (fm != null) {
            val metrics = paint.fontMetricsInt
            fm.ascent = min(metrics.ascent, -ceil(scene.baseline * ratio).toInt())
            fm.descent = max(metrics.descent, ceil((scene.height - scene.baseline) * ratio).toInt())
            fm.top = min(metrics.top, fm.ascent)
            fm.bottom = max(metrics.bottom, fm.descent)
        }
        return ceil(scene.width * ratio).toInt().coerceAtLeast(1)
    }
    override fun draw(canvas: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
        val ratio = scale(paint)
        painter.draw(canvas, scene, x, y - scene.baseline * ratio, ratio)
    }
}
