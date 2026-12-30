@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.hqbot.android

import androidx.compose.ui.platform.testTag

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal enum class InfoTab(val title: String) {
    ABOUT("About"), BRAIN("Brain"), CHATS("Chats"), ARTIFACTS("Artifacts"), SETTINGS("Settings")
}

@Composable internal fun BotInfo(m: HqModel) {
    val bot = m.bot ?: return
    val account = m.account ?: return
    key(account.key, bot.key, m.botInfoVisit) {
        val shown = m.styled(bot)
        val linked = m.origin != null
        val tabs = InfoTab.entries.filter { item ->
            when (item) {
                InfoTab.ARTIFACTS -> !linked && m.engine != Engine.OPENCLAW && m.pages.any { it.id == "artifacts" }
                InfoTab.SETTINGS -> !linked
                else -> true
            }
        }
        var selection by rememberSaveable { mutableStateOf(InfoTab.ABOUT) }
        val tab = selection.takeIf(tabs::contains) ?: InfoTab.ABOUT
        var editing by remember { mutableStateOf(false) }
        var baseline by remember { mutableStateOf(bot) }
        var look by remember { mutableStateOf(shown) }
        var discard by remember { mutableStateOf(false) }
        var chats by remember { mutableStateOf(false) }
        fun edit() {
            if (linked) { m.fullLinkedInfo(); return }
            baseline = bot
            look = shown
            editing = true
        }
        fun close() {
            if (!editing) m.back()
            else if (look.localLook().toString() != shown.localLook().toString()) discard = true
            else editing = false
        }
        LaunchedEffect(bot) {
            if (!editing || look.localLook().toString() == shown.localLook().toString()) {
                baseline = bot
                look = shown
            }
        }
        androidx.activity.compose.BackHandler(editing) { close() }
        val dispatcher = androidx.activity.compose.LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
        val positions = rememberSaveableStateHolder()
        val offsets = InfoTab.entries.associateWith { rememberScrollState() }
        Column(Modifier.fillMaxSize()) {
            BotInfoBar(editing, edit = if (editing || linked) null else ::edit,
                back = { if (dispatcher == null) close() else dispatcher.onBackPressed() })
            if (editing) {
                Column(Modifier.testTag("bot.face.editor").verticalScroll(rememberScrollState()).padding(bottom = 18.dp)) {
                    BotIdentity(m, look, null)
                    PortraitEditor(m, baseline, look, { look = it }, { baseline = bot; look = shown })
                }
            } else if (tab == InfoTab.ARTIFACTS) {
                BotSectionsBar(tabs, tab) { selection = it }
                BotArtifacts(m, shown)
            } else {
                // Keep the viewport and its clipping layer attached when the tab changes.
                // Swapping entire scroll containers can leave the old layer on screen.
                Column(Modifier.fillMaxWidth().verticalScroll(offsets.getValue(tab)).padding(bottom = 22.dp)) {
                    BotIdentity(m, shown, if (linked) null else ::edit)
                    BotShortcuts(m, bot)
                    BotSectionsBar(tabs, tab) { selection = it }
                    positions.SaveableStateProvider(tab.name) {
                        when (tab) {
                            InfoTab.ABOUT -> BotAbout(m, bot) { selection = InfoTab.BRAIN }
                            InfoTab.BRAIN -> BotBrain(m, bot)
                            InfoTab.CHATS -> BotConversations(m, bot) { chats = true }
                            InfoTab.SETTINGS -> BotPreferences(m, bot, ::edit)
                            InfoTab.ARTIFACTS -> Unit
                        }
                    }
                }
            }
        }
        if (chats) {
            ChatDrawer(m, primaryThread(bot, m.threads), onlyThreads = false, fromBots = true) { chats = false }
        }
        if (discard) Confirm("Discard Bot edits?", "Your unsaved changes to " + shown.name + " will be lost.", "Discard",
            { discard = false }, confirm = { discard = false; editing = false })
    }
}

@Composable internal fun ColorChoices(colors: Map<String, Color>, selected: String, change: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        colors.forEach { (name, color) ->
            Box(Modifier.size(48.dp).clip(CircleShape).clickable { change(name) }.padding(5.dp)
                .background(color, CircleShape).semantics { contentDescription = name }, contentAlignment = Alignment.Center) {
                if (selected == name) Icon(Icons.Rounded.Check, "Selected", tint = Color.White)
            }
        }
    }
}

@Composable internal fun ModelPicker(
    m: HqModel, inline: Boolean, swipe: ThinkingSwipe? = null, onBrowse: (() -> Unit)? = null, close: () -> Unit,
) {
    val bot = m.bot ?: return
    val key = m.selected?.key
    val brain = inline && m.brainDetail == BrainDetail.MODEL
    val active = if (inline || key == null) ModelChoice(bot.model, bot.provider) else
        ModelChoice.parse(m.prefs.child("chatModels").child(key)).takeIf { it.model.isNotEmpty() }
            ?: m.chat?.model?.takeIf { it.model.isNotEmpty() } ?: ModelChoice(bot.model, bot.provider)
    val api = m.api
    val canPatch = api !is ClawGateway || api.can("sessions.patch")
    val canListModels = api !is ClawGateway || api.can("models.list")
    val hasLocalOverride = !inline && key != null && ModelChoice.parse(m.prefs.child("chatModels").child(key)).model.isNotEmpty()
    val hasGatewayOverride = api is ClawGateway && m.selected?.takeIf { !it.fresh }?.let {
        !api.currentModel(it.sid)?.model.isNullOrEmpty()
    } == true
    var staged by remember(api, bot.key, key) { mutableStateOf(active) }
    var availability by remember(api) { mutableStateOf(ModelAvailability.empty) }
    var items by remember(api) { mutableStateOf<List<ModelChoice>>(emptyList()) }
    var menus by remember(api) { mutableStateOf(com.hqbot.android.modelpolicies.ModelMenus()) }
    var filter by rememberSaveable { mutableIntStateOf(0) }
    var query by rememberSaveable { mutableStateOf("") }
    var chosenProvider by rememberSaveable { mutableStateOf("") }
    var providerMenu by remember { mutableStateOf(false) }
    var prices by remember(api, key) { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var confirm by remember(api, bot.key, key, active, brain) { mutableStateOf<ModelChoice?>(null) }
    var issue by remember { mutableStateOf("") }
    var refresh by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val favorites = m.prefs.namesOf("modelStars")
    val recent = m.prefs.namesOf("modelRecent")
    var clearStars by remember(api) { mutableStateOf<List<String>?>(null) }
    var speedOffer by remember(api, key) { mutableStateOf<SpeedOffer?>(null) }
    fun ModelChoice.tag() = provider + "/" + model
    val card = onBrowse != null
    // The Add sheet only needs the current model’s capabilities. Skip the full menu
    // lookup for attachments and leave OpenClaw’s model changes in its own picker.
    val loadOptions = !card || m.online && !m.readOnly && api !is ClawGateway && active.model.isNotBlank()
    LaunchedEffect(api, refresh, loadOptions) {
        if (!loadOptions) { items = emptyList(); loading = false; return@LaunchedEffect }
        if (api == null || api.profile != bot.key) { loading = false; issue = "Reconnect to this Bot first."; return@LaunchedEffect }
        if (!canListModels) { loading = false; items = emptyList(); return@LaunchedEffect }
        loading = true; issue = ""
        try {
            val catalog = (api as? HermesGateway)?.modelAvailability(forComposer = card)
            val rows = catalog?.choices ?: if (!inline && api is ClawGateway) api.models(m.selected) else api.models()
            val choices = if (card) null else api.menuPreferences()
            if (api !== m.api || api.profile != m.bot?.key) return@LaunchedEffect
            if (choices != null) menus = choices
            availability = catalog ?: ModelAvailability.empty
            items = if (choices == null || api is ClawGateway) rows else choices.catalog(rows, active)
            staged = availability.options(staged).constrain(staged)
        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (e: Exception) { issue = e.notice() }
        finally { loading = false }
    }
    fun ModelChoice.displayName() = menus.modelName(provider, model) ?: model
    fun providerLabel(provider: String) = menus.providerName(provider) ?: provider
    val filtered = remember(items, chosenProvider, query, filter, favorites, recent, menus, inline) {
        items.filter {
            (chosenProvider.isEmpty() || it.provider == chosenProvider) &&
                (query.isBlank() || it.model.contains(query, true) || it.provider.contains(query, true) ||
                    it.displayName().contains(query, true) || providerLabel(it.provider).contains(query, true) ||
                    inline && it.model.replace('-', ' ').contains(query, true)) &&
                when (filter) { 1 -> it.tag() in favorites; 2 -> it.tag() in recent; else -> true }
        }
    }
    fun select(row: ModelChoice) {
        val options = availability.options(row)
        if (saving || loading || !options.available) return
        staged = when {
            inline || api is ClawGateway -> row
            row.tag() == active.tag() -> options.constrain(active)
            else -> modelPreset(m.prefs, bot.key, row, options)
        }
        issue = ""
    }
    val selectedOptions = availability.options(staged)
    val remoteOwner = remember(api, key, inline) {
        if (inline || api !is HermesGateway) null
        else m.chat?.takeIf { (it.modelSession || !api.authority) && !it.thread.fresh }?.let {
            ChatModelOwner.from(api, it, api.authority)
        }
    }
    var modelReview by remember(remoteOwner, active) { mutableStateOf<ModelReview?>(null) }
    val writable = !m.readOnly && (remoteOwner == null || api != null && m.mayChangeModel(api, remoteOwner))
    fun listed(model: ModelChoice) = items.any { it.tag() == model.tag() }
    fun allowed(model: ModelChoice) = listed(model) || brain && menus.allowCustomDefault(model, items, availability)
    fun save(review: ModelReview? = null, choice: ModelChoice = staged) {
        val options = availability.options(choice)
        if (api == null || api.profile != bot.key || saving || m.api !== api || !m.currentGateway(api) ||
            m.bot?.key != bot.key || !inline && key != m.selected?.key || loading || !options.accepts(choice) ||
            !writable || m.readOnly || !m.online || !allowed(choice) || speedOffer != null) return
        if (card && (key == null || choice.tag() != active.tag() || !m.inForeground || m.switching || m.nav.page != "conversation" ||
                m.chat?.running == true || m.sending[key] == true || m.loading[key] == true || key in m.transfers)) return
        val preferred = if (remoteOwner != null && choice.tag() != active.tag())
            savedModelSpeed(m.prefs, bot.key, choice, options) else null
        saving = true
        scope.launch {
            try {
                if (inline) {
                    if (api.demo) m.demoBotModel(bot.key, choice)
                    else {
                        val result = api.rpc("profiles.configure", obj("name" to bot.key, "model" to choice.model,
                            "provider" to choice.provider.ifBlank { null }))
                        if (!result.optBoolean("ok") || result.optBoolean("confirm_required"))
                            throw GatewayError("The gateway requires additional review. The Bot default was not changed.")
                        m.checkDefaultModel(api, choice)
                    }
                } else if (key != null) {
                    if (remoteOwner != null) {
                        val question = api.applyChatModel(remoteOwner, choice, options, review) {
                            m.mayChangeModel(api, remoteOwner)
                        }
                        if (question != null) {
                            modelReview = question
                            return@launch
                        }
                        // The saved session now owns the selection. A retained per-send override
                        // would mask a later change made on another device.
                        m.setScoped("chatModels", key, null)
                        m.updateChatModel(key, choice)
                        if (preferred == null) m.refreshChat()
                    } else {
                        m.setScoped("chatModels", key, choice.json())
                    }
                    if (api !is ClawGateway) {
                        val preset = choice.presetKey(bot.key)
                        val saved = m.prefs.child("modelPresets").child(preset).copyObject()
                        m.setScoped("modelPresets", preset, saved.put("reasoning", choice.reasoning))
                    }
                }
                m.set("modelRecent", JSONArray((listOf(choice.tag()) + recent).distinct().take(30)))
                if (preferred != null && api is HermesGateway && key != null && remoteOwner != null) {
                    // Model and speed are different gateway operations. A missing or stale speed
                    // reading must never retry the successful model change.
                    val offer = try { m.speedOffer(api, key, remoteOwner, choice, preferred) }
                    catch (e: kotlinx.coroutines.CancellationException) { throw e }
                    catch (_: Exception) { null }
                    if (offer != null) {
                        speedOffer = offer
                        return@launch
                    }
                }
                if (!card) close()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { issue = e.notice() }
            finally { saving = false }
        }
    }
    val allowPrices = !inline && key != null && api != null && m.engine != Engine.OPENCLAW && m.currentGateway(api) &&
        api.profile == bot.key && m.nav.page == "conversation"
    if (prices && allowPrices && api != null) {
        Box(Modifier.fillMaxWidth().fillMaxHeight(.94f)) {
            com.hqbot.android.prices.ModelPricesPage(api, active.model, active.provider,
                onChoose = { model, provider ->
                    prices = false
                    if (m.selected?.key == key && m.bot?.key == bot.key && m.api === api &&
                        m.currentGateway(api) && m.nav.page == "conversation" && !saving) {
                        val row = items.singleOrNull { it.model == model && it.provider == provider }
                        if (row == null || !availability.options(row).available) {
                            issue = "This model isn’t available in this Bot’s menu. Refresh the menu and check model settings."
                        } else {
                            select(row)
                            filter = 0
                            query = row.model
                            chosenProvider = row.provider
                            issue = ""
                        }
                    }
                }, onClose = { prices = false })
        }
        return
    }
    LaunchedEffect(allowPrices) { if (!allowPrices) prices = false }
    val searching = inline && WindowInsets.ime.getBottom(LocalDensity.current) > 0
    if (onBrowse != null) {
        val options = availability.options(active)
        val stops = if (loadOptions && listed(active) && options.accepts(active)) options.efforts else emptyList()
        ComposerModelCard(m.styled(bot), active, stops, swipe, m.online, saving, issue.takeIf { stops.isNotEmpty() }.orEmpty(),
            enabled = writable && !loading && !saving && modelReview == null && m.chat?.running != true &&
                key != null && m.sending[key] != true && m.loading[key] != true && key !in m.transfers,
            browse = onBrowse) { effort ->
            issue = ""
            val next = active.copy(reasoning = effort)
            staged = next
            save(choice = next)
        }
    } else if (brain) {
        key(api, bot.key, key) {
            BrainModels(m.styled(bot).name, active, staged, items, menus, availability, loading, saving, issue,
                query, { query = it }, { refresh++ }, { select(it) },
                enabled = writable && m.online && !loading && !saving, review = { confirm = it })
        }
    } else Column(Modifier.fillMaxWidth().fillMaxHeight(if (inline) 1f else .94f).padding(bottom = 12.dp)) {
        if (!inline) Header("Model & thinking", "This chat · " + m.styled(bot).name, back = close) {
            if (allowPrices) TextButton({ prices = true }, enabled = !saving && !loading && items.isNotEmpty()) { Text("Prices") }
        }
        else {
            Section("Default model · " + m.styled(bot).name)
            if (!searching && m.engine != Engine.OPENCLAW && api != null && m.currentGateway(api))
                LinkRow("Model settings", "models", "Context, helpers, fallbacks and routing", { m.navigate("model-policies") })
        }
        SearchField(query, "Search models and providers", { query = it }) {
            Box {
                ActionIcon("Provider filter", Icons.Rounded.Tune) { providerMenu = true }
                DropdownMenu(providerMenu, { providerMenu = false }) {
                    Choice("All providers", { providerMenu = false }) { chosenProvider = "" }
                    items.map { it.provider }.filter { it.isNotEmpty() }.distinct().forEach { provider ->
                        Choice(providerLabel(provider), { providerMenu = false }) { chosenProvider = provider }
                    }
                }
            }
        }
        Segments(listOf("All", "Favorites", "Recent"), filter) { filter = it }
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("Current · " + active.displayName().ifBlank { "Gateway default" },
                Modifier.weight(1f).padding(vertical = 7.dp), color = muted)
            if (filter == 1 && favorites.isNotEmpty()) TextButton({ clearStars = favorites.toList() },
                enabled = !saving && !loading) { Text("Clear favorites") }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (issue.isNotBlank()) Text(issue, Modifier.padding(16.dp), color = MaterialTheme.colorScheme.error)
        LazyColumn(Modifier.weight(1f)) {
            if (filtered.isEmpty() && !loading) item { EmptyState("No models found", "Change the search or check your provider connection.",
                "Refresh") { refresh++ } }
            itemsIndexed(filtered, key = { index, row -> "${row.tag()}:$index" }) { index, row ->
                val available = availability.options(row).available
                val selected = staged.tag() == row.tag()
                val shape = if (inline) {
                    val top = if (index == 0) 20.dp else 0.dp
                    val bottom = if (index == filtered.lastIndex) 20.dp else 0.dp
                    Modifier.padding(horizontal = 14.dp).clip(RoundedCornerShape(top, top, bottom, bottom))
                        .background(if (selected) accent.copy(alpha = .12f) else well)
                } else Modifier
                Row(Modifier.fillMaxWidth().then(shape).clickable(enabled = available && !saving) { select(row) }
                    .padding(start = if (inline) 12.dp else 20.dp, end = if (inline) 2.dp else 10.dp, top = 6.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    val brand = if (inline) com.hqbot.android.quota.providerBrand(row.provider) else "custom"
                    if (brand != "custom") {
                        com.hqbot.android.quota.ProviderLogo(brand)
                        Spacer(Modifier.width(10.dp))
                    }
                    Column(Modifier.weight(1f)) {
                        // An aggregator preset is a name chosen by its owner, not a model slug.
                        val label = if (brand != "custom" && brand != "moa") modelTitle(row.model, row.provider, menus) else row.displayName()
                        Text(label, fontWeight = if (inline && selected) FontWeight.SemiBold else FontWeight.Medium)
                        val description = listOf(providerLabel(row.provider), row.model.takeIf { it != label }.orEmpty())
                            .filter { it.isNotEmpty() }.joinToString(" · ")
                        Text(description, color = muted, fontSize = 13.sp)
                        if (!inline && api is HermesGateway && row.tag() in favorites) {
                            val options = availability.options(row)
                            val effort = modelPreset(m.prefs, bot.key, row, options).reasoning
                            val fast = savedModelSpeed(m.prefs, bot.key, row, options)
                            val remembered = listOfNotNull(effort.takeIf { it.isNotBlank() }?.let { "$it effort" },
                                fast?.let { if (it) "Fast Mode" else "normal speed" })
                            if (remembered.isNotEmpty()) Text("Last used · " + remembered.joinToString(" · "),
                                color = muted, fontSize = 13.sp)
                        }
                        if (!available) Text("Unavailable", color = MaterialTheme.colorScheme.error, fontSize = 13.sp)
                    }
                    if (selected) Icon(if (inline) Icons.Rounded.CheckCircle else Icons.Rounded.Check, "Selected", tint = accent)
                    IconButton({ m.updateSet("modelStars", row.tag()) }) {
                        Icon(if (row.tag() in favorites) Icons.Rounded.Star else Icons.Rounded.StarOutline, "Favorite " + row.model,
                            tint = if (row.tag() in favorites) Color(0xFFB86B04) else muted)
                    }
                }
                if (inline && index != filtered.lastIndex) HorizontalDivider(Modifier.padding(horizontal = 27.dp),
                    thickness = .5.dp, color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        if (!inline && m.engine != Engine.OPENCLAW && staged.model.isNotEmpty() &&
            selectedOptions.available && selectedOptions.efforts.isNotEmpty()) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                (listOf("") + selectedOptions.efforts).forEach { effort ->
                    FilterChip(staged.reasoning == effort, { staged = staged.copy(reasoning = effort) }, enabled = !saving,
                        label = { Text(effort.ifEmpty { "Default effort" }.replaceFirstChar { it.uppercase() }) })
                }
            }
        }
        if (api is HermesGateway && remoteOwner != null && selectedOptions.fast && staged.tag() == active.tag()) {
            ChatSpeed(m, api, remoteOwner, staged, saving, { saving = it }, { issue = it })
        }
        if (!inline && api is ClawGateway && !canPatch) {
            Text("Changing the model for this chat requires sessions.patch permission.", Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                color = muted, fontSize = 13.sp)
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            if (!inline && key != null) TextButton({
                val currentThread = m.selected
                if (api is HermesGateway && remoteOwner != null && writable && !saving) {
                    saving = true
                    scope.launch {
                        try {
                            api.applyChatModel(remoteOwner, null, PickOptions(), null) { m.mayChangeModel(api, remoteOwner) }
                            m.setScoped("chatModels", key, null)
                            m.updateChatModel(key, ModelChoice(bot.model, bot.provider))
                            m.refreshChat()
                            close()
                        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                        catch (e: Exception) { issue = e.notice() }
                        finally { saving = false }
                    }
                } else if (api is ClawGateway && currentThread != null && !currentThread.fresh && hasGatewayOverride && canPatch) {
                    if (!saving) {
                        saving = true
                        scope.launch {
                            try {
                                val reset = api.clearModel(currentThread)
                                m.setScoped("chatModels", key, null)
                                if (reset != null) m.updateChatModel(key, reset)
                                close()
                            } catch (e: Exception) { issue = e.notice() }
                            finally { saving = false }
                        }
                    }
                } else {
                    m.setScoped("chatModels", key, null)
                    close()
                }
            }, enabled = !saving && writable && (api !is ClawGateway || hasLocalOverride || m.selected?.fresh == true || !hasGatewayOverride || (m.online && canPatch))) {
                Text(if (api is ClawGateway && !canPatch && hasLocalOverride) "Clear local override" else "Use Bot default")
            }
            Button({ if (inline) confirm = staged else save() }, enabled = !saving && !loading && m.online && canPatch &&
                selectedOptions.accepts(staged) && listed(staged) &&
                writable && (!inline || m.engine != Engine.OPENCLAW)) {
                Text(if (inline) "Set default" else "Apply")
            }
        }
        if (inline && m.engine == Engine.OPENCLAW) Text("Default models are managed in OpenClaw.", Modifier.padding(16.dp), color = muted)
    }
    clearStars?.let { reviewed ->
        Confirm("Clear model favorites?", (if (reviewed.size == 1) "Remove the last favorite" else "Remove all " + reviewed.size + " favorites") +
            " for this account. Your current model, recent choices, effort and speed settings stay the same.",
            "Remove all", { clearStars = null }) {
            if (api != null && api === m.api && m.currentGateway(api) && !saving && !loading &&
                reviewed == m.prefs.namesOf("modelStars")) m.set("modelStars", JSONArray())
            else issue = "Your favorites changed. Review the list again."
        }
    }
    speedOffer?.let { offer ->
        if (api is HermesGateway && offer.current(m, api)) {
            RestoreModelSpeed(offer, keep = { speedOffer = null; close() }) {
                if (saving || speedOffer != offer) return@RestoreModelSpeed
                speedOffer = null
                saving = true
                scope.launch {
                    try { api.changeSpeed(offer.owner, offer.before, offer.fast) { offer.current(m, api) } }
                    catch (e: kotlinx.coroutines.CancellationException) { throw e }
                    catch (e: Exception) { if (m.api === api && m.selected?.key == key) m.notice = e.notice() }
                    finally { saving = false }
                    close()
                }
            }
        } else LaunchedEffect(offer) { speedOffer = null; close() }
    }
    confirm?.let { choice ->
        val notice = if (!listed(choice)) "\n\nThis ID isn’t in the menu for " + choice.provider +
            ". Verify that your provider supports it. Usage and costs may change." else ""
        Confirm("Change Bot default?", "Use " + choice.model + " for " + bot.name + " across devices on this gateway." + notice,
            "Set default", { confirm = null }) {
            confirm = null
            if (allowed(choice) && availability.options(choice).accepts(choice)) save(choice = choice)
            else issue = "The model list changed. Choose the model again."
        }
    }
    modelReview?.let { review ->
        Confirm("Change this chat’s model?", staged.model + " · " + staged.provider + "\n\n" +
            review.warning.ifBlank { "This model may increase your costs. Confirm the change for this chat only." },
            "Change model", { modelReview = null }, confirm = { save(review) })
    }
}
