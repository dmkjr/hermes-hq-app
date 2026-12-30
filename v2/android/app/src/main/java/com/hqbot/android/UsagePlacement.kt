package com.hqbot.android

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.hqbot.android.quota.LocalQuotaAppearance
import com.hqbot.android.quota.QuotaAppearance
import com.hqbot.android.quota.QuotaButton
import com.hqbot.android.quota.QuotaState
import com.hqbot.android.quota.UsageDirection
import com.hqbot.android.quota.rememberQuotaState
import org.json.JSONObject

internal const val USAGE_LISTS = "usageOnBotsAndSessions"
internal const val USAGE_LABEL = "Usage on Bots & Sessions"
internal const val USAGE_BARS = "usageBars"
internal const val USAGE_BARS_LABEL = "Usage Bars"
internal val JSONObject.usageDirection get() = UsageDirection.read(opt(USAGE_BARS))

private val LocalQuota = staticCompositionLocalOf<QuotaState?> { null }

private data class UsageInputs(
    val api: MobileGateway?,
    val claw: Boolean,
    val provider: String,
    val sessionId: String,
)

/** Share one meter across tabs. The reader performs work only while an eligible header is visible. */
@Composable
internal fun WithUsage(m: HqModel, content: @Composable () -> Unit) {
    if (m.origin != null) {
        content()
        return
    }
    val inputs by remember(m) {
        derivedStateOf {
            val api = m.api?.takeIf { m.online && it.accountId == m.account?.key }
            val claw = m.engine == Engine.OPENCLAW
            val session = m.chat?.takeIf { it.thread.profile == api?.profile }
            val provider = session?.model?.provider?.takeIf(String::isNotBlank)
                ?: m.bots.singleOrNull { it.key == api?.profile }?.provider.orEmpty()
            val sessionId = session?.thread?.sid?.ifBlank { session.runtime }.orEmpty()
            UsageInputs(api, claw, provider, sessionId)
        }
    }
    val api = inputs.api
    val claw = inputs.claw
    val quota = rememberQuotaState(api, claw, inputs.provider, inputs.sessionId) {
        api != null && m.inForeground && !m.switching && m.api === api && m.currentGateway(api) &&
            (!claw || (api as? ClawGateway)?.can("usage.status") == true)
    }
    CompositionLocalProvider(LocalQuota provides quota) { content() }
}

@Composable
internal fun HeaderUsage(m: HqModel, place: String, controlsAfter: Int) {
    // A list can remain on screen beside a conversation in a split layout.
    if (m.usageOnLists != (place != "more") ||
        m.engine == Engine.OPENCLAW && m.online && (m.api as? ClawGateway)?.can("usage.status") != true) return
    val state = LocalQuota.current ?: return
    val title = if (place == "sessions") 115 else 85
    val reserved = (48 * controlsAfter + 8 + title * LocalDensity.current.fontScale).dp
    val appearance = QuotaAppearance(m.prefs.usageDirection, m.prefs.optBoolean("reduceMotion"))
    CompositionLocalProvider(LocalQuotaAppearance provides appearance) {
        QuotaButton(state, slots = 3, contrast = m.prefs.optBoolean("contrast"), reserved = reserved)
    }
    Spacer(Modifier.width(8.dp))
}
