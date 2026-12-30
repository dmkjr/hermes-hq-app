package com.hqbot.android

import androidx.compose.runtime.*
import com.hqbot.android.pluginpages.*
import kotlinx.coroutines.CancellationException

internal fun PluginPageLink.place() = Place(destination,
    if (plugin == "hermes-hq-proactive") "Check-ins" else title, "Marketplace", "plugins",
    listOf(plugin, pageKey, title, description, bot, "@$profile", "plugin page dashboard").joinToString(" "),
    Scope.HERMES)

internal fun HqModel.pluginRoster(): List<String> {
    val hidden = hiddenBots(bots, prefs)
    return bots.map { it.key }.filterNot { it in hidden }
}

internal fun HqModel.placeFor(route: String): Place? =
    Directory[route] ?: pluginIndex?.resolve(route)?.takeIf { it.profile in pluginRoster() }?.place()

internal fun HqModel.pluginDetail(route: String, grouped: Boolean = false): String? {
    if (!isPluginPageDestination(route)) return null
    val index = pluginIndex ?: return null
    val page = index.resolve(route) ?: return null
    val ids = if (grouped) index.more.firstOrNull { it.primary.plugin == page.plugin }?.owners?.map { it.profile }
        ?: listOf(page.profile) else listOf(page.profile)
    val names = ids.take(3).mapNotNull { key -> bots.firstOrNull { it.key == key }?.let(::styled)?.name }
    return names.joinToString(" · ") + if (ids.size > 3) " + " + (ids.size - 3) else ""
}

/** Manifests may only describe the current visible roster. The reader revalidates a manifest
 * before fetching content, even when the user opened it from a previously saved pin. */
private class PluginApi(
    val base: HqApi, override val profiles: List<String>,
) : HqApi by base

@Composable internal fun DiscoverPlugins(m: HqModel) {
    if (m.engine == Engine.OPENCLAW) return
    val gateway = m.workspaceApi() ?: return
    val accountId = m.account?.key ?: return
    val roster = m.pluginRoster()
    val direct = m.nav.page == "plugin-pages" || isPluginPageDestination(m.nav.page)
    val needed = direct || m.nav.page in setOf("more", "edit-tabs") ||
        m.savedPins.any(::isPluginPageDestination)
    val active = m.inForeground && m.online && !m.credentialsForm
    LaunchedEffect(accountId, m.workEpoch, roster, needed, active) {
        if (!active || !needed || roster.isEmpty()) return@LaunchedEffect
        if (!direct) kotlinx.coroutines.delay(400)
        val source = PluginApi(gateway, roster)
        try {
            val index = discoverPluginPages(source)
            if (m.currentGateway(gateway) && m.pluginRoster() == roster) {
                m.acceptPluginPages(index)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The directory offers a retry on a connection change.
        }
    }
}

@Composable internal fun PluginHost(m: HqModel, api: HqApi, route: String) {
    val profiles = m.pluginRoster()
    val source = remember(api, profiles) { PluginApi(api, profiles) }
    val destination = route.takeIf(::isPluginPageDestination).orEmpty()
    val original = m.selected?.key
    PluginPages(source, destination, onDraft = { text ->
        if (m.api === api && m.currentGateway(api) && m.pluginRoster() == profiles &&
            m.nav.page == route && m.selected?.key == original && api.profile == m.bot?.key) m.append(text)
    }, onClose = {
        if (m.nav.stack.isEmpty() && m.nav.previous == null) m.selectTab("more") else m.back()
    }, onSelectPage = { page ->
        if (m.api === api && m.currentGateway(api) && m.nav.page == route) m.showPluginPage(page)
    }, isCurrent = {
        m.api === api && m.currentGateway(api) && m.pluginRoster() == profiles && m.nav.page == route &&
            m.inForeground && !m.changing && !m.switching && !m.credentialsForm
    })
}
