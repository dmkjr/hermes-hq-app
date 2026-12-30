package com.hqbot.android.groups

import androidx.activity.compose.BackHandler
import kotlinx.coroutines.flow.first
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.hqbot.android.HqApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

val LocalGroupsPolicy = staticCompositionLocalOf { GroupsPolicy() }
internal val LocalMemberChat = staticCompositionLocalOf<((String, String) -> Boolean)?> { null }

internal object DemoAccounts {
    private val fixtures = mutableMapOf<String, GroupDemo>()
    @Synchronized fun get(account: String) = fixtures.getOrPut(sha(account)) { GroupDemo() }
}

/** Body only. The parent owns the page heading, account selector, navigation and direct chat. */
@Composable
fun GroupsPage(
    api: HqApi, onDraft: (String) -> Unit, target: String = "", onTargetHandled: () -> Unit = {},
    directoryHeader: @Composable () -> Unit = {}, create: Boolean = false,
    closeMembership: (() -> Unit)? = null, onProtected: (Set<String>) -> Unit = {}
) {
    val policy = LocalGroupsPolicy.current
    val audio = LocalRoomAudio.current
    val client by rememberUpdatedState(api)
    val currentPolicy by rememberUpdatedState(policy)
    val insert by rememberUpdatedState(onDraft)
    val context = LocalContext.current.applicationContext
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val demo = api.demo
    val demoAccount = remember(api.accountId, demo) { if (demo) DemoAccounts.get(api.accountId) else null }
    val profile = if (demoAccount != null) api.profile.takeIf { it in demoAccount.profiles } ?: "default" else api.profile
    val profiles = if (demo) emptyList() else api.profiles.toList()
    if (!demo && (api.accountId.isBlank() || !profile.profileId())) {
        directoryHeader()
        GroupEmpty("Choose a gateway", "Select a Bot on a connected Hermes gateway to open group chats.")
        return
    }
    key(api.accountId, profile, profiles, demo, policy, lifecycle) {
        val scope = rememberCoroutineScope()
        val h = remember {
            val sample = demoAccount
            val gateway = if (sample != null) GroupGateway(sample.profiles, GroupsPolicy(
                readOnly = policy.readOnly, profileApprovalModes = true), sample)
            else GroupGateway.live(api, policy, { client }) {
                policy == currentPolicy && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            }
            val storage = sample?.storage ?: GroupFiles(context, api.accountId)
            val recordings = if (sample == null) audio else RoomAudio(api, samples = sample.audio) {
                client === api && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            }
            GroupHub(gateway, scope, storage, profile, demo, recordings,
                onRoomsChanged = { com.hqbot.android.invalidateGatewayRooms(api.accountId) }) { text -> insert(text) }
        }
        val clock = com.hqbot.android.LocalMuteClock.current
        com.hqbot.android.LocalHostedInbox.current?.Attach(api.accountId, h)
        val expiry = h.nextMuteExpiry()
        LaunchedEffect(h, h.foreground, expiry, clock) {
            if (expiry != null && h.foreground) {
                clock.await(expiry)
                h.expireMutes(clock.now())
            }
        }
        val listState = rememberLazyListState()
        val protect by rememberUpdatedState(onProtected)
        val guarded = h.protectedProfiles()
        LaunchedEffect(h, guarded) { guarded?.let(protect) }
        DisposableEffect(h, lifecycle) {
            val observer = LifecycleEventObserver { _, event ->
                when (event) {
                    Lifecycle.Event.ON_RESUME -> h.foreground = true
                    Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP -> if (h.foreground) h.pause()
                    else -> Unit
                }
            }
            h.foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            lifecycle.addObserver(observer)
            onDispose {
                h.protectedProfiles()?.let(protect)
                lifecycle.removeObserver(observer)
                h.dispose()
            }
        }
        LaunchedEffect(h, h.foreground) {
            if (h.foreground) h.refresh()
        }
        // The roster and the initial refresh can settle in the same frame. Wait for
        // the actual ready state, then consume the destination only after selection.
        val handled by rememberUpdatedState(onTargetHandled)
        LaunchedEffect(h, target, create) {
            if (closeMembership != null || target.isBlank() && !create) return@LaunchedEffect
            snapshotFlow { h.foreground && !h.reading && !h.stale && !h.busy && h.panel == null &&
                h.directory != null }.first { it }
            if (h.hasRoom && (create || h.room?.key == target)) { handled(); return@LaunchedEffect }
            if (create && target.isBlank()) {
                val index = h.directory
                if (h.canCreate && index != null) h.open { MembersForm(h, index) }
                else h.notice = "Check the available Bots and your permissions before creating a group."
                handled()
                return@LaunchedEffect
            }
            val exact = h.directory?.rooms?.singleOrNull { it.key == target }
            if (exact != null) h.select(exact)
            else h.notice = "That room is no longer available on this gateway."
            handled()
        }
        LaunchedEffect(h, h.foreground, h.room?.key, h.panel == null) {
            if (!h.foreground || h.panel != null) return@LaunchedEffect
            var idlePolls = 0
            var lastVersion = h.current?.let { it.room.updated to it.entries.size }
            while (isActive && h.foreground && h.panel == null) {
                val active = h.current?.working == true || h.current?.pending == true
                val version = h.current?.let { it.room.updated to it.entries.size }
                if (active || version != lastVersion) {
                    idlePolls = 0
                    lastVersion = version
                }
                val intervalMs = when {
                    !h.hasRoom -> 60_000L
                    active -> 4_000L
                    idlePolls == 0 -> 15_000L
                    idlePolls == 1 -> 30_000L
                    else -> 60_000L
                }
                delay(intervalMs)
                if (!h.stale && !h.busy && !h.reading && h.panel == null) {
                    h.refresh(silent = true)
                    if (!active && h.hasRoom) idlePolls++
                }
            }
        }

        if (closeMembership != null) {
            MembershipPicker(h, api.profile, closeMembership)
        } else {
            BackHandler(enabled = h.panel == null && (h.hasRoom || h.search.isNotEmpty() || h.busy)) {
                if (h.hasRoom) h.back() else if (!h.busy) h.search = ""
            }
            Column(Modifier.fillMaxSize().imePadding().testTag("groups.page"), horizontalAlignment = Alignment.CenterHorizontally) {
                if (h.current == null) directoryHeader()
                Column(Modifier.widthIn(max = 840.dp).fillMaxSize().onPreviewKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown || h.panel != null) false
                    else when {
                        e.key == Key.Escape && h.hasRoom -> { h.back(); true }
                        e.key == Key.Escape && h.search.isNotEmpty() -> { h.search = ""; true }
                        e.key == Key.R && (e.isCtrlPressed || e.isMetaPressed) -> { h.refresh(); true }
                        else -> false
                    }
                }) {
                    StatusLine(h)
                    val view = h.current
                    if (view == null) {
                        val index = h.directory
                        if (index == null) {
                            if (h.issue.isEmpty()) GroupEmpty("Loading groups…", "Checking this gateway’s Bots and rooms.")
                        } else Directory(h, index, listState)
                    } else key(view.room.key) {
                        val conversation = rememberLazyListState()
                        when (h.pane) {
                            GroupPane.Conversation -> GroupConversation(h, view, conversation)
                            GroupPane.Info -> GroupInfo(h, view)
                            GroupPane.Activity -> GroupActivityPage(h, view)
                        }
                    }
                }
            }
        }
        h.panel?.invoke()
    }
}

private fun GroupRoom.matches(query: String): Boolean {
    val term = query.removePrefix("@")
    return name.contains(term, true) || owner.contains(term, true) ||
        members.any { member -> (listOf(member.label, member.handle, member.profile) + member.aliases)
            .any { it.contains(term, true) } }
}

@Composable
private fun Directory(h: GroupHub, index: GroupIndex, listState: androidx.compose.foundation.lazy.LazyListState) {
    var hidden by remember { mutableStateOf(false) }
    val search = h.search.trim()
    val matched = index.rooms.filter { room ->
        (!h.bookFor(room).hidden || hidden) && (search.isEmpty() || room.matches(search) ||
            h.bookFor(room).section.contains(search, true))
    }
    val ordered = matched.sortedWith(compareByDescending<GroupRoom> { h.bookFor(it).pinned }
        .thenByDescending { h.bookFor(it).draft.present }.thenByDescending { it.updated }.thenBy { it.name })
    val sections = ordered.groupBy {
        val local = h.bookFor(it)
        when {
            local.hidden -> "Hidden"
            local.pinned > 0 -> "Pinned"
            local.section.isNotBlank() -> local.section
            else -> "Group chats"
        }
    }
    Row(Modifier.fillMaxWidth().padding(start = 14.dp, top = 4.dp, end = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
        GroupSearch(h.search, "Find groups or Bots", Modifier.weight(1f).testTag("groups.search")) { h.search = it }
        GroupIcon(Icons.Outlined.Refresh, "Refresh groups", !h.busy && !h.reading) { h.refresh() }
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val count = index.rooms.count { h.bookFor(it).hidden }
        if (count > 0) TextButton(onClick = { hidden = !hidden }, modifier = Modifier.weight(1f)) {
            Text(if (hidden) "Hide hidden" else "Hidden ($count)", maxLines = 2)
        } else Spacer(Modifier.weight(1f))
        FilledTonalButton(onClick = { h.open { MembersForm(h, index) } }, enabled = h.canCreate,
            modifier = Modifier.testTag("groups.new")) {
            Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text("New group chat")
        }
    }
    LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(bottom = 22.dp)) {
        if (index.warning.isNotBlank()) item("warning") { Detail(index.warning, modifier = Modifier.padding(16.dp)) }
        if (!h.canCreate && !h.busy && index.warning.isEmpty()) item("reason") {
            Detail(if (index.features.readOnly) READ_ONLY else if (index.bots.count { !it.hidden && !it.readOnly } < 2)
                "Add a second available Bot to create a group." else "Group creation isn’t available on this gateway.",
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
        }
        if (ordered.isEmpty()) item("empty") {
            if (search.isNotEmpty()) GroupEmpty("No matching groups", "Search by room name, Bot name or @handle.")
            else GroupEmpty("No group chats", "Choose two to six Bots to start a conversation together.")
        }
        for ((section, rooms) in sections) {
            if (sections.size > 1 || section != "Group chats") item("section:$section") {
                Caption(section, Modifier.padding(start = 16.dp, top = 12.dp, bottom = 4.dp))
            }
            items(rooms, key = { "room:" + it.key }) { r ->
                DirectoryRow(h, r)
                HorizontalDivider(Modifier.padding(start = 72.dp), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = .6f))
            }
        }
    }
}

@Composable
private fun DirectoryRow(h: GroupHub, room: GroupRoom) {
    val local = h.bookFor(room)
    val pin = local.pinned > 0
    val muted = h.mutedUntil(room) > System.currentTimeMillis()
    val unread = local.unread || local.lastRead?.let { (if (room.hosted) room.latest else room.updated) > it } == true
    val detail = when {
        local.waiting != null -> "Check member reply"
        local.outbox != null -> "Check delivery"
        local.plan != null -> "Review next turn"
        local.draft.memo != null -> "Draft · Voice memo"
        local.draft.present -> "Draft · " + local.draft.text.ifBlank { "Reply" }
        local.history.isNotEmpty() -> local.history.last().let { it.speaker(room) + " · " + it.displayText }
        else -> room.members.joinToString(", ") { it.label }
    }
    Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).testTag("groups.room.${room.key}").clickable(role = Role.Button,
            enabled = !h.busy, onClickLabel = "Open group") {
            h.select(room)
        }.padding(vertical = 11.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically) {
            GroupPortrait(local.forDisplay(room))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (unread && !muted) Surface(Modifier.size(9.dp), shape = CircleShape, color = MaterialTheme.colorScheme.primary) {}
                    Text(room.name, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                        fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Detail(groupTime(room.updated), 1)
                }
                Detail(detail, 1)
                Detail(listOfNotNull(if (unread) "Unread" else null, if (muted) "Muted" else null, room.source, "${room.members.size} Bots",
                    if (room.readOnly) "Read-only" else null).joinToString(" · "), 1)
            }
        }
        GroupIcon(if (pin) Icons.Outlined.PushPin else Icons.Outlined.MoreVert,
            if (pin) "Pinned group options for ${room.name}" else "Group options for ${room.name}") {
            h.open { OrganizeForm(h, room) }
        }
    }
}
