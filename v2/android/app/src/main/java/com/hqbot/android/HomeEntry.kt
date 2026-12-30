package com.hqbot.android

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.net.Uri
import android.widget.RemoteViews
import androidx.compose.runtime.*

/** System entry points are navigation only. Widgets and shortcuts contain no Bot, host, file or message data. */
internal const val ACTION_START = "com.hqbot.android.OPEN"
internal const val ACTION_REVIEW = "com.hqbot.android.REVIEW"
internal val entryRoutes = linkedMapOf("compose" to "New chat", "sessions" to "Sessions",
    "tasks" to "Tasks", "bots" to "Bots", "bot-chat" to "Bot Chat", "voice-note" to "Voice note",
    "quick-actions" to "Favorites", "pinned" to "Tiles", ADD_TASK to "Add task", "jobs" to "Jobs",
    "goals" to "Goals", "inbox" to "Inbox")

internal fun destination(context: Context, route: String) =
    Intent(context, MainActivity::class.java).setAction(ACTION_START).setData(Uri.parse("hq-local://open/$route"))
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

internal fun updateShortcuts(context: Context, allowed: Set<String>) {
    val manager = context.getSystemService(ShortcutManager::class.java)
    runCatching {
        val routes = entryRoutes.filterKeys { it in botShortcuts || it in allowed }.entries
            .take(manager.maxShortcutCountPerActivity).associate { it.toPair() }
        if (manager.isRateLimitingActive) return
        val launcher = LauncherAccess(context).current().singleOrNull()?.component(context) ?: return
        val shortcuts = manager.dynamicShortcuts
        if (shortcuts.map { it.id }.toSet() == routes.keys && shortcuts.all { it.activity == launcher }) return
        manager.dynamicShortcuts = routes.entries.take(manager.maxShortcutCountPerActivity).mapIndexed { index, (id, label) ->
            ShortcutInfo.Builder(context, id).setActivity(launcher).setRank(index).setIntent(destination(context, id)).setShortLabel(label)
                .setIcon(Icon.createWithResource(context, R.drawable.hq_icon)).build()
        }
    }
}

class HqWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
        for (id in appWidgetIds) {
            val views = RemoteViews(context.packageName, R.layout.hq_shortcuts)
            for ((view, route) in mapOf(R.id.widget_new to "compose", R.id.widget_chats to "sessions", R.id.widget_bots to "bots")) {
                val action = PendingIntent.getActivity(context, view, destination(context, route),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                views.setOnClickPendingIntent(view, action)
            }
            manager.updateAppWidget(id, views)
        }
    }
}

@Composable internal fun SystemEntry(m: HqModel) {
    PublishWidgetSummaries(m)
    LaunchedEffect(m.nav.page, m.widgetJump) {
        if (m.widgetJump?.kind?.route != m.nav.page) m.widgetJump = null
    }
    LaunchedEffect(m.nav.page, m.favoriteVisit) {
        if (m.nav.page != "quick-actions") m.favoriteVisit = null
    }
    LaunchedEffect(m.nav.page, m.workShortcut) {
        if (m.workShortcut?.route != m.nav.page) m.workShortcut = null
    }
    LaunchedEffect(m.entry, m.link, m.account, m.credentialsForm, m.inForeground, m.switching) {
        if (m.link != LinkState.STARTING && !m.credentialsForm && m.inForeground && !m.switching) m.enterWhenReady()
    }
    LaunchedEffect(m.account, m.pages.map { it.id }, m.link) {
        if (m.online && m.engine != Engine.DEMO) m.publishShortcuts()
    }
    val accountId = m.account?.key
    val workspace = m.nav.page == "workspace"
    LaunchedEffect(accountId, m.workEpoch, m.inForeground, m.online, workspace) {
        if (m.inForeground && m.online && m.engine != Engine.OPENCLAW) {
            if (!workspace) kotlinx.coroutines.delay(500)
            val currentApi = m.api
            if (currentApi != null && m.inForeground && m.online && (workspace || m.taskSwitch.state == null)) {
                m.taskSwitch.refresh(currentApi)
            }
        }
    }
    val enabled = m.prefs.taskRemindersEnabled()
    LaunchedEffect(accountId, m.workEpoch, enabled, m.inForeground, m.online) {
        if (enabled && m.inForeground && m.online) {
            kotlinx.coroutines.delay(350)
            m.monitorDeadlines()
        }
    }
    val visible = m.selected?.takeIf { m.focused && !it.fresh && !m.credentialsForm }
    DisposableEffect(visible?.key, m.account) {
        val current = m.account?.takeIf { it.engine == Engine.HERMES }?.let { account ->
            visible?.let { account.key to it.key }
        }
        InboxVisibility.selected = current
        onDispose { if (InboxVisibility.selected == current) InboxVisibility.selected = null }
    }
    LaunchedEffect(visible?.key, m.account, m.entry, m.incomingChat) {
        if (visible != null && m.entry.isEmpty() && m.incomingChat == null) {
            m.storeLastChat(visible)
            m.viewed(visible)
        }
    }
    LaunchedEffect(m.incomingChat, m.account, m.link, m.credentialsForm, m.switching, m.inForeground) {
        if (m.link in setOf(LinkState.ONLINE, LinkState.OFFLINE, LinkState.SIGN_IN) &&
            m.inForeground && !m.switching && !m.credentialsForm) m.openIncomingChat()
    }
}
