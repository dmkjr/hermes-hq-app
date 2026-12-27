package com.hqbot.android.work

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.hqbot.android.LocalBotPortraits
import com.hqbot.android.darkMode
import java.time.Duration
import java.time.Instant
import org.json.JSONObject

@Composable
private fun laneTint(lane: String): Color {
    val colors = MaterialTheme.colorScheme
    return when (lane) {
        "blocked", "needs_you" -> colors.error
        "running", "ready", "build" -> colors.primary
        "done", "ship" -> if (darkMode) Color(0xff74dcaf) else Color(0xff076c41)
        "review", "scheduled", "check" -> colors.tertiary
        else -> colors.onSurfaceVariant
    }
}

@Composable
internal fun LaneHeader(lane: String, count: Int) {
    val tint = laneTint(lane)
    val description = laneHelp[lane]
    var info by remember(lane) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp)
            .then(if (description == null) Modifier else Modifier.clickable(
                onClickLabel = if (info) "Hide lane description" else "Explain this lane"
            ) { info = !info }).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(tint, CircleShape))
            Text(lane.human(), Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() },
                style = MaterialTheme.typography.titleMedium)
            Text(count.toString(), Modifier.background(tint.copy(alpha = .10f), CircleShape)
                .padding(horizontal = 10.dp, vertical = 2.dp), style = MaterialTheme.typography.labelMedium, color = tint)
        }
        if (info && description != null) Hint(description)
    }
}

internal fun JSONObject.boardAge(now: Instant = Instant.now()): String {
    val at = listOf("updated_at", "completed_at", "created_at").firstNotNullOfOrNull { parseMoment(str(it)) } ?: return ""
    val age = Duration.between(at, now)
    return when {
        age.isNegative -> ""
        age.toDays() > 0 -> "${age.toDays()}d"
        age.toHours() > 0 -> "${age.toHours()}h"
        age.toMinutes() > 0 -> "${age.toMinutes()}m"
        else -> "Now"
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun KanbanOverviewCard(card: JSONObject, compact: Boolean, lines: List<FactoryLine> = emptyList(), open: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val owner = card.str("assignee")
    val who = LocalBotPortraits.current[owner]?.name ?: masked(owner).ifBlank { "Unassigned" }
    val priority = card.optInt("priority")
    val comments = card.optInt("comment_count")
    val summary = masked(card.cardSummary().take(500))
    val stamp = card.boardAge()
    Surface(onClick = open, modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp).testTag("kanban.card." + card.id),
        shape = RoundedCornerShape(22.dp), border = BorderStroke(.65.dp, colors.outlineVariant.copy(alpha = .45f)),
        color = if (darkMode) colors.surfaceContainerHigh else colors.surface, contentColor = colors.onSurface) {
        Column(Modifier.padding(horizontal = 15.dp, vertical = 13.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Text(masked(card.title), fontWeight = FontWeight.Medium, fontSize = 16.sp, lineHeight = 20.sp,
                maxLines = if (compact) 2 else 4, overflow = TextOverflow.Ellipsis)
            if (card.status == "blocked") {
                Surface(shape = RoundedCornerShape(6.dp), border = BorderStroke(.65.dp, colors.error.copy(alpha = .40f)),
                    color = colors.error.copy(alpha = .09f), contentColor = colors.error) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(14.dp))
                        Text(summary.ifBlank { "Blocked" }, Modifier.padding(start = 6.dp),
                            style = MaterialTheme.typography.labelMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            } else if (summary.isNotBlank() && (compact || card.str("result").isNotBlank() ||
                card.str("latest_summary").isNotBlank() || card.str("last_failure_error").isNotBlank())) {
                Hint(summary, maxLines = 2)
            }
            lines.forEach { line ->
                Text(line.text, style = MaterialTheme.typography.labelMedium,
                    color = if (line.alert) colors.error else colors.onSurfaceVariant)
            }
            CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
                ProvideTextStyle(MaterialTheme.typography.labelMedium) {
                    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(7.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(Modifier.weight(1f).widthIn(min = 68.dp).heightIn(min = 22.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            if (owner.isBlank()) {
                                Icon(Icons.Outlined.PersonOutline, null, Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                            } else MiniPortrait(owner)
                            Text(who, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (priority > 0) {
                            val flag = if (priority >= 3) colors.primary else colors.onSurfaceVariant
                            Row(Modifier.heightIn(min = 22.dp).background(flag.copy(alpha = .1f), RoundedCornerShape(5.dp))
                                .padding(horizontal = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Outlined.Flag, "Priority", Modifier.size(13.dp), tint = flag)
                                Text(priority.toString(), color = flag)
                            }
                        }
                        if (comments > 0) Row(Modifier.heightIn(min = 22.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Outlined.ChatBubbleOutline, "Comments", Modifier.size(13.dp))
                            Text(" $comments")
                        }
                        if (stamp.isNotBlank()) Text(stamp, Modifier.padding(vertical = 3.dp))
                    }
                }
            }
        }
    }
}
