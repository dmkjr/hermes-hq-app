// [sessions-m9] What the Sessions Filter & Sort menu, its button and the strip under the chips say
// (docs/spec/3x-sessions.md §3.2, §3.4, §5, §6; the web's `S/ui-lists/filter-menu.ts`, `filter-token.ts`,
// `filter-strip.tsx`). Pure: the menu is a tree of plain nodes the view controller turns into a `UIMenu`, so every
// word here is unit-tested without UIKit.

import Foundation

// MARK: - Projects (§3.4)

/// A project the list can be narrowed to or grouped by. Under All two bots can each have a project on one folder: the
/// key is the folder, so they are one entry.
nonisolated struct SessionProjectEntry: Hashable, Sendable, Identifiable {
    var key: String
    var label: String
    /// [own-folder] New Chat: a folder Hermes found by itself, not a saved project (listed under "In a folder").
    var isFolder = false
    /// Shortest path ending that distinguishes this name in the account, computed before filtering.
    var pathSuffix: String? = nil
    var id: String { key }
    var displayName: String { pathSuffix.map { "\(label) · \($0)" } ?? label }

    func matches(_ query: String) -> Bool {
        let path = key.hasPrefix("/") || key.hasPrefix("~/") ? key : ""
        return query.split(whereSeparator: \.isWhitespace).allSatisfy { part in
            label.localizedStandardContains(String(part)) || path.localizedStandardContains(String(part))
        }
    }
}

nonisolated enum SessionProjects {
    /// The key and name of "no project" (the web's `isNoProject` bucket, `B/ui-lists-gates.ts:110-113`).
    static let homeKey = "home"
    static let homeLabel = "Home"

    /// Select whole characters, including composed letters and digits in non-Latin names.
    static func initials(_ label: String) -> String? {
        let words = label.split { !$0.isLetter && !$0.isNumber }
        guard let first = words.first?.first else { return nil }
        var mark = String(first)
        if words.count > 1, let next = words[1].first { mark.append(next) }
        return String(mark.uppercased().prefix(2))
    }

    /// Compare names as users search them. Retain real path casing, and include the leading slash
    /// when a complete root is the suffix of another root (e.g. /site and /other/site).
    static func pathSuffixes(_ entries: [SessionProjectEntry]) -> [String: String] {
        var byName: [String: Set<String>] = [:]
        for entry in entries {
            let name = entry.label.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                .folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
            byName[name, default: []].insert(entry.key)
        }
        var result = [String: String]()
        for keys in byName.values where keys.count > 1 {
            var counts = [String: Int]()
            var parts = [String: [String]]()
            for path in keys where path.hasPrefix("/") || path.hasPrefix("~/") {
                var tail = ""
                for part in path.split(separator: "/").reversed() {
                    tail = tail.isEmpty ? String(part) : "\(part)/\(tail)"
                    counts[tail, default: 0] += 1
                    parts[path, default: []].append(tail)
                }
                if tail.isEmpty { result[path] = path }
            }
            for (path, tails) in parts {
                result[path] = tails.first { counts[$0] == 1 } ?? path
            }
        }
        return result
    }

    /// A project's key: its folder without a trailing slash (never expanded: the folder is the gateway computer's).
    static func key(_ project: SessionProject, profile: String) -> String {
        var root = project.root.trimmingCharacters(in: .whitespacesAndNewlines)
        while root.count > 1, root.hasSuffix("/") { root.removeLast() }
        return root.isEmpty || project.useProjectId == true ? "id:\(profile)/\(project.id)" : root
    }

    /// Every bot's projects as one list: one entry per key, named by the first bot in `order` that has it, sorted by
    /// name (case-insensitive, numbers in order). Without Home.
    static func entries(_ projectsByProfile: [String: [SessionProject]], order: [String]) -> [SessionProjectEntry] {
        var seen = Set<String>()
        var out: [SessionProjectEntry] = []
        let profiles = order.filter { projectsByProfile[$0] != nil } + projectsByProfile.keys.filter { !order.contains($0) }.sorted()
        for profile in profiles {
            for project in projectsByProfile[profile] ?? [] {
                let key = key(project, profile: profile)
                guard seen.insert(key).inserted else { continue }
                out.append(SessionProjectEntry(key: key, label: project.label))
            }
        }
        let suffixes = pathSuffixes(out + [SessionProjectEntry(key: homeKey, label: homeLabel)])
        for index in out.indices { out[index].pathSuffix = suffixes[out[index].key] }
        return out.sorted { a, b in
            let order = a.label.compare(b.label, options: [.caseInsensitive, .numeric])
            return order == .orderedSame ? a.key < b.key : order == .orderedAscending
        }
    }

    /// What Filter › Project lists: the projects with Home last, and nothing at all unless there is more than one
    /// entry counting Home (`projects.length > 1`).
    static func menuEntries(_ projectsByProfile: [String: [SessionProject]], order: [String]) -> [SessionProjectEntry] {
        let entries = entries(projectsByProfile, order: order)
        return entries.isEmpty ? [] : entries + [SessionProjectEntry(key: homeKey, label: homeLabel)]
    }

    /// A missing total is unknown. Trust a zero only when every participating profile agrees.
    static func verifiedEmpty(_ projectsByProfile: [String: [SessionProject]], bot: String?) -> Set<String> {
        var confirmed = Set<String>(), unknownOrOccupied = Set<String>()
        for (profile, projects) in projectsByProfile where bot == nil || bot == profile {
            for project in projects {
                let id = key(project, profile: profile)
                if project.sessionCount == 0 && project.hasMore != true { confirmed.insert(id) }
                else { unknownOrOccupied.insert(id) }
            }
        }
        return confirmed.subtracting(unknownOrOccupied)
    }

    static func owner(_ session: SessionSummary, in projects: [SessionProject]) -> SessionProject? {
        if let id = session.projectId, let match = projects.first(where: { $0.id == id }) { return match }
        if let match = projects.first(where: { $0.isAuto != true && $0.sessionIds?.contains(session.id) == true }) {
            return match
        }
        // Discovered repository membership also outranks a shared working directory.
        if let match = projects.first(where: { $0.isAuto == true && $0.sessionIds?.contains(session.id) == true }) {
            return match
        }
        guard let id = SessionProject.owner(of: session.cwd, in: projects) else { return nil }
        return projects.first { $0.id == id }
    }

    static func key(for session: SessionSummary, projectsByProfile: [String: [SessionProject]]) -> String {
        guard let projects = projectsByProfile[session.profile], let project = owner(session, in: projects) else { return homeKey }
        return key(project, profile: session.profile)
    }

    /// The key of the project that holds a chat's folder (the longest folder match); Home when none does.
    static func key(cwd: String?, profile: String, projectsByProfile: [String: [SessionProject]]) -> String {
        guard let projects = projectsByProfile[profile], !projects.isEmpty,
              let id = SessionProject.owner(of: cwd, in: projects), let project = projects.first(where: { $0.id == id }) else { return homeKey }
        return key(project, profile: profile)
    }

    /// Resolves `cwd` against `profile`'s projects first, falling back to any other profile's registered project
    /// folders/worktrees (longest match) so a second bot working in a shared coding repo isn't dropped into Home.
    static func keyAcrossProfiles(cwd: String?, profile: String, projectsByProfile: [String: [SessionProject]],
                                  linkedRepos: [(project: String, path: String)] = []) -> String {
        let own = key(cwd: cwd, profile: profile, projectsByProfile: projectsByProfile)
        if own != homeKey { return own }
        guard let trimmed = cwd?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return homeKey }
        var best: (key: String, length: Int)?
        for (other, projects) in projectsByProfile where other != profile {
            for project in projects {
                let projectKey = key(project, profile: other)
                for path in project.paths where trimmed == path || trimmed.hasPrefix(path.hasSuffix("/") ? path : path + "/") {
                    if path.count > (best?.length ?? -1) { best = (projectKey, path.count) }
                }
            }
        }
        for repo in linkedRepos {
            let path = repo.path.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !path.isEmpty else { continue }
            if trimmed == path || trimmed.hasPrefix(path.hasSuffix("/") ? path : path + "/"), path.count > (best?.length ?? -1) {
                best = (repo.project, path.count)
            }
        }
        return best?.key ?? homeKey
    }

    /// [project-pills] What each project's chats are doing now (`SessionProjectState`), by project key: every state
    /// one of its chats is in. Archived chats count for nothing.
    static func states(_ sessions: [SessionSummary], projectsByProfile: [String: [SessionProject]]) -> [String: Set<SessionProjectState>] {
        var out: [String: Set<SessionProjectState>] = [:]
        for session in sessions where !session.archived {
            let found = SessionProjectState.of(session)
            guard !found.isEmpty else { continue }
            let key = key(for: session, projectsByProfile: projectsByProfile)
            out[key, default: []].formUnion(found)
        }
        return out
    }

    /// [project-pills] The project pills, in order: what needs the owner first (Needs You, then Ready, then Working,
    /// then the quiet ones), favorites first within each, then the user's order (Reorder Projects…), then the newest
    /// chat, then by name (`entries`' order). Home is not a pill. An archived project is left out, unless `showArchived`:
    /// then it comes last, marked.
    static func pillEntries(_ entries: [SessionProjectEntry], newest: [String: Double], order: [String],
                            favorites: Set<String>, states: [String: Set<SessionProjectState>] = [:],
                            archived: Set<String> = [], showArchived: Bool = false) -> [SessionProjectPill] {
        let projects = entries.filter { $0.key != homeKey && (showArchived || !archived.contains($0.key)) }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let place = Dictionary(projects.enumerated().map { ($1.key, $0) }, uniquingKeysWith: { first, _ in first })
        let pills = projects.map { entry in
            SessionProjectPill(entry: entry, states: states[entry.key] ?? [], archived: archived.contains(entry.key))
        }
        return pills.sorted { a, b in
            if a.archived != b.archived { return b.archived }
            if a.state != b.state { return a.state.rawValue < b.state.rawValue }
            let fa = favorites.contains(a.key), fb = favorites.contains(b.key)
            if fa != fb { return fa }
            let ra = rank[a.key], rb = rank[b.key]
            if let ra, let rb, ra != rb { return ra < rb }
            if (ra != nil) != (rb != nil) { return ra != nil }
            let ta = newest[a.key] ?? -.infinity, tb = newest[b.key] ?? -.infinity
            if ta != tb { return ta > tb }
            return (place[a.key] ?? 0) < (place[b.key] ?? 0)
        }
    }
}

/// [project-pills] Owner 2026-11-15 ("a way to manage coding projects"): a project's state comes from its chats, never
/// set by hand (it would be stale the moment a bot finished); only Archive is the owner's. In rank order.
/// [project-sort] A project page's ⋯ › Sort: what needs the owner first (the default), newest first, or
/// [project-by-status] by status (owner 2026-11-22, after T3 Code's sidebar: "show if sessions are done and ready for
/// you to view/reply"): a section per state, Needs You, New, Working, then Earlier.
nonisolated enum ProjectPageSort: String, Hashable, Sendable, CaseIterable {
    case needsMeFirst = "needs-me-first", newest, byStatus = "by-status"
    var title: String {
        switch self {
        case .needsMeFirst: "Needs Me First"
        case .newest: "Newest"
        case .byStatus: "By Status"
        }
    }
}

nonisolated enum SessionProjectState: Int, Hashable, Sendable, CaseIterable {
    /// A bot waits on the owner there (an approval, a question).
    case needsYou
    /// A bot finished and its reply is not read yet: go and review it.
    case ready
    /// A bot is at work there now.
    case working
    case quiet

    /// One state per chat, including when a pending approval arrives during a running turn.
    static func primary(_ session: SessionSummary) -> Self {
        if session.status == .needsInput { return .needsYou }
        if session.unread { return .ready }
        if session.isRunning || session.status == .working { return .working }
        return .quiet
    }

    static func of(_ session: SessionSummary) -> Set<SessionProjectState> {
        let state = primary(session)
        return state == .quiet ? [] : [state]
    }

    /// VoiceOver's word for it; nil when quiet.
    var spoken: String? {
        switch self {
        case .needsYou: "Needs you"
        case .ready: "New"   // [sessions-ux] one word on the page for a reply not read yet
        case .working: "Working"
        case .quiet: nil
        }
    }
}

/// [project-pills] One project pill: the project, what its chats are doing, and whether it is archived.
nonisolated struct SessionProjectPill: Hashable, Sendable, Identifiable {
    var entry: SessionProjectEntry
    var states: Set<SessionProjectState> = []
    var archived = false
    var id: String { entry.key }
    var key: String { entry.key }
    var label: String { entry.label }
    var pathSuffix: String? { entry.pathSuffix }
    /// The first of its states in rank order (`quiet` with none).
    var state: SessionProjectState { SessionProjectState.allCases.first(where: states.contains) ?? .quiet }

    /// A status pill (Needs You, Working, New, Done) keeps the projects it stands for.
    func matches(_ chip: SessionStatusChip) -> Bool {
        switch chip {
        case .needsYou: states.contains(.needsYou)
        case .working: states.contains(.working)
        case .new: states.contains(.ready)
        case .done: archived
        }
    }
}

// MARK: - State and words

/// Everything the menu, the button and the strip read.
nonisolated struct SessionFilterState: Hashable, Sendable {
    var prefs = SessionsViewPrefs()
    /// Show › Background Runs (not a filter: it is not counted, does not fill the button, Clear Filters leaves it).
    var showBackgroundRuns = false
    /// Show › Outside Chats (not a filter either). Show › Archived is `prefs.showArchived`: it adds rows too, so it is
    /// not a filter either.
    var showOutsideChats = false
    /// The chip's bot (never stored).
    var botFilter: String? = nil
    /// Filter › Project's list (Home last); empty when the gateway has no projects.
    var projects: [SessionProjectEntry] = []
    var botCount = 1
    /// Some listed chat reports spend ("a cost sort would rank a list of zeroes").
    var anySpend = false
    /// Either unread source holds a Sessions chat.
    var hasUnread = false
    /// Stock OpenClaw gateway: hides Hermes-only Projects and Outside Chats, and offers OpenClaw's own Group By (Kind,
    /// Sessions, Recent, Repo, Agent).
    var openClaw = false
    /// [openclaw-chats] The menu ends with "Manage Sessions…" (the table of keys, kinds, status and tokens): the
    /// iPhone's way into it, on an OpenClaw gateway with that page on hand. The Mac has it at the foot of its list.
    var manageSessions = false
    /// OpenClaw gateway currently has coding/worktree sessions with repository metadata (enables Group By › Repo).
    var anyOpenClawRepo = false
    /// Live counts per `SessionStatus` under the active scope, shown beside each Filter › Status option.
    var statusCounts: [SessionStatus: Int] = [:]
}

nonisolated enum SessionFilterWords {
    static func name(_ sort: SessionSortBy) -> String {
        switch sort {
        case .updated: "Updated"
        case .created: "Created"
        case .status: "Status"
        case .tokens: "Tokens"
        case .cost: "Cost"
        case .manual: "Manual"
        }
    }

    static func name(_ group: SessionGroupBy) -> String {
        switch group {
        case .date: "Recent"          // [sessions-fresh] Pinned, Projects, then Recent: no date headers now
        case .project: "Project"
        case .bot: "Bot"
        case .status: "Status"
        }
    }

    static func name(_ detail: SessionRowDetail) -> String {
        switch detail {
        case .time: "Time"
        case .preview: "Preview"
        case .tokens: "Tokens"
        case .cost: "Cost"
        }
    }

    static func name(_ status: SessionStatus) -> String {
        switch status {
        case .needsInput: "Needs Input"
        case .working: "Working"
        case .unread: "Unread"
        case .draft: "Draft"
        case .idle: "Idle"
        }
    }

    /// C-07 (`filter-token.ts:15-17`): a project the list does not have narrows nothing, so it is not counted.
    static func effectiveProjects(_ state: SessionFilterState) -> Set<String> {
        state.prefs.projectFilter.intersection(state.projects.map(\.key))
    }

    /// [project-pills] The projects the button and the strip count: none while the pills are the projects (the lit
    /// pill says which, as a bot pill does).
    static func countedProjects(_ state: SessionFilterState) -> Set<String> {
        state.prefs.pills == .projects ? [] : effectiveProjects(state)
    }

    static func filterCount(_ state: SessionFilterState) -> Int {
        state.prefs.statusFilter.count + countedProjects(state).count
    }

    /// A chip is a filter for the end row, the deeper read and the empty state; not for the button or the strip.
    /// [project-pills] Nor is a project pill.
    static func filtersActive(_ state: SessionFilterState) -> Bool {
        filterCount(state) > 0 || state.botFilter != nil || !effectiveProjects(state).isEmpty
    }

    /// The button's accessible name (`filter-button.tsx:13-33`).
    static func buttonLabel(_ state: SessionFilterState) -> String {
        let count = filterCount(state)
        return count == 0 ? "Filter and Sort" : "Filter and Sort, \(count) \(count == 1 ? "filter" : "filters") on"
    }

    /// The button's value (`filterToken`): the names when there are at most two, else "N Filters".
    static func token(_ state: SessionFilterState) -> String? {
        let count = filterCount(state)
        guard count > 0 else { return nil }
        let picked = countedProjects(state)
        let names = SessionStatus.allCases.filter(state.prefs.statusFilter.contains).map(name)
            + state.projects.filter { picked.contains($0.key) }.map(\.displayName)
        return names.count == count && count <= 2 ? names.joined(separator: " · ") : "\(count) \(count == 1 ? "Filter" : "Filters")"
    }

    /// The strip (`filterStripText`): status names in menu order, then "Project" / "N Projects"; one or two joined
    /// " · ", else "N Filters" (projects count once). Never the chip's bot, nor Show's choices.
    static func stripText(_ state: SessionFilterState) -> String? {
        let projects = countedProjects(state).count
        let names = SessionStatus.allCases.filter(state.prefs.statusFilter.contains).map(name)
            + (projects == 0 ? [] : [projects == 1 ? "Project" : "\(projects) Projects"])
        guard !names.isEmpty else { return nil }
        return names.count <= 2 ? names.joined(separator: " · ") : "\(names.count) Filters"
    }

    /// "Any" (or `none`), one or two names joined ", ", else "N Selected" (`picked`, `filter-menu.ts:41-44`).
    static func picked(_ names: [String], none: String = "Any") -> String {
        names.isEmpty ? none : names.count > 2 ? "\(names.count) Selected" : names.joined(separator: ", ")
    }

    static func detailSubtitle(_ state: SessionFilterState) -> String {
        picked(detailOptions(state).filter(state.prefs.shownDetail.contains).map(name), none: "None")
    }

    static func statusSubtitle(_ state: SessionFilterState) -> String {
        picked(SessionStatus.allCases.filter(state.prefs.statusFilter.contains).map(name))
    }

    /// nil when there are no projects to list (the submenu then holds only New Project…).
    static func projectSubtitle(_ state: SessionFilterState) -> String? {
        guard !state.projects.isEmpty else { return nil }
        return picked(state.projects.filter { state.prefs.projectFilter.contains($0.key) }.map(\.displayName))
    }

    /// Show's checks that are on, in the menu's order: one by its row's own title ("Outside Chats"), two or three by
    /// their first words ("Outside, Background, Archived", which the menu wraps onto more lines rather than cut),
    /// "Chats" with none. [tester batch 3, 2026-10-25] With all three on it read "Runs, Archived": Outside Chats was
    /// never named.
    static func showSubtitle(_ state: SessionFilterState) -> String {
        if state.openClaw {
            // [openclaw-chats] No Snoozed here: Snoozed is always a folded line at the foot of the list.
            let on = [state.prefs.showArchived ? "Archived" : nil,
                      state.showBackgroundRuns ? "Background Runs" : nil].compactMap { $0 }
            guard on.count > 1 else { return on.first ?? "Active" }
            return on.map { $0.components(separatedBy: " ")[0] }.joined(separator: ", ")
        }
        let on = [state.showOutsideChats ? "Outside Chats" : nil, state.showBackgroundRuns ? "Background Runs" : nil,
                  state.prefs.showArchived ? "Archived" : nil].compactMap { $0 }
        guard on.count > 1 else { return on.first ?? "Chats" }
        return on.map { $0.components(separatedBy: " ")[0] }.joined(separator: ", ")
    }

    /// "None" while the list is one run without headers (Sort By Tokens or Cost), else the choice (C-10).
    static func groupSubtitle(_ state: SessionFilterState) -> String {
        if SessionListPipeline.isFlat(state.prefs) { return "None" }
        if state.openClaw { return state.prefs.openClawGrouping.title }
        return name(state.prefs.groupBy)
    }

    static func openClawGroupOptions(_ state: SessionFilterState) -> [OpenClawChatsGrouping] {
        OpenClawChatsGrouping.allCases.filter { option in
            switch option {
            case .repo: state.anyOpenClawRepo || state.prefs.openClawGrouping == .repo
            case .agent: state.botCount > 1 || state.prefs.openClawGrouping == .agent
            default: true
            }
        }
    }

    /// Cost is offered only once some chat reports spend, or while it is the choice.
    static func sortOptions(_ state: SessionFilterState) -> [SessionSortBy] {
        SessionSortBy.allCases.filter { $0 != .cost || state.anySpend || state.prefs.sortBy == .cost }
    }

    /// Project is offered only when the gateway has projects (never on OpenClaw), Bot only with a second bot; either while it is the choice.
    static func groupOptions(_ state: SessionFilterState) -> [SessionGroupBy] {
        SessionGroupBy.allCases.filter { option in
            switch option {
            case .project: !state.openClaw && (!state.projects.isEmpty || state.prefs.groupBy == .project)
            case .bot: state.botCount > 1 || state.prefs.groupBy == .bot
            default: true
            }
        }
    }

    /// [manual-order] Group By's last row: "Reorder Projects…" / "Reorder Bots…" while those groups are drawn.
    static func reorderTitle(_ state: SessionFilterState) -> String? {
        guard !SessionListPipeline.isFlat(state.prefs) else { return nil }
        switch state.prefs.groupBy {
        case .project: return state.projects.isEmpty ? nil : "Reorder Projects…"
        case .bot: return state.botCount > 1 ? "Reorder Bots…" : nil
        default: return nil
        }
    }

    static func detailOptions(_ state: SessionFilterState) -> [SessionRowDetail] {
        SessionRowDetail.allCases.filter { $0 != .cost || state.anySpend || state.prefs.rowDetail.contains(.cost) }
    }
}

// MARK: - The menu (§5)

nonisolated enum SessionFilterAction: Hashable, Sendable {
    case sort(SessionSortBy)
    case group(SessionGroupBy)
    case openClawGroup(OpenClawChatsGrouping)
    case detail(SessionRowDetail)
    case status(SessionStatus)
    case project(String)
    case newProject
    /// [manual-order] Group By › Reorder Projects… / Reorder Bots… (opens the reorder page).
    case reorderGroups
    case allBots
    case runs
    case outside
    case snoozed
    case archived
    /// [sessions-fresh] Show › Bot Faces.
    case botFaces
    /// Show › Project Chats in Recent.
    case projectChatsInRecent
    /// [chats-projects] Show › Projects (the Chats side's projects).
    case showProjects
    case clear
    case readAll
    /// [openclaw-chats] "Manage Sessions…": opens the sessions table (nothing in the list changes).
    case manageSessions
}

/// One row of the menu: an action, a submenu, or an inline group.
nonisolated struct SessionFilterNode: Hashable, Sendable {
    nonisolated enum Kind: Hashable, Sendable {
        case action(SessionFilterAction)
        /// `single`: one choice, checked (Sort By, Group By).
        case submenu(single: Bool)
        case inline
    }
    /// The accessibility identifier, and the menu's identity while it is open.
    var id: String
    var title: String
    var subtitle: String? = nil
    var symbol: String? = nil
    var checked = false
    var disabled = false
    var keepsOpen = false
    var kind: Kind
    var children: [SessionFilterNode] = []
}

nonisolated enum SessionFilterMenuModel {
    /// Which row ends the menu. It is chosen when the menu opens and is not swapped while it stays open; its disabled
    /// state follows the toggles (`liveRows`, `filter-menu.ts:53-63`).
    nonisolated enum End: Hashable, Sendable { case clear, readAll }

    static func end(_ state: SessionFilterState) -> End { SessionFilterWords.filtersActive(state) ? .clear : .readAll }

    /// [openclaw-chats] The menu's row, and the Mac list's foot row ("Manage sessions", no dots: it is a row there).
    static let manageSessionsTitle = "Manage Sessions…"
    static let manageSessionsSubtitle = "Keys, kinds, status and tokens"
    static let manageSessionsRowTitle = "Manage sessions"

    static func nodes(_ state: SessionFilterState, end: End? = nil) -> [SessionFilterNode] {
        typealias W = SessionFilterWords
        let prefs = state.prefs
        func check(_ id: String, _ title: String, _ on: Bool, _ action: SessionFilterAction, symbol: String? = nil) -> SessionFilterNode {
            SessionFilterNode(id: id, title: title, symbol: symbol, checked: on, keepsOpen: true, kind: .action(action))
        }
        let sort = SessionFilterNode(
            id: "sessions.filter.sort", title: "Sort By", subtitle: W.name(prefs.sortBy), symbol: "arrow.up.arrow.down",
            kind: .submenu(single: true),
            children: W.sortOptions(state).map {
                SessionFilterNode(id: "sessions.filter.sort.\($0.rawValue)", title: W.name($0), checked: $0 == prefs.sortBy, kind: .action(.sort($0)))
            })
        var groupRows: [SessionFilterNode]
        if state.openClaw {
            groupRows = W.openClawGroupOptions(state).map {
                SessionFilterNode(id: "sessions.filter.ocgroup.\($0.rawValue)", title: $0.title,
                                  checked: $0 == prefs.openClawGrouping,
                                  disabled: SessionListPipeline.isFlat(prefs), kind: .action(.openClawGroup($0)))
            }
        } else {
            groupRows = W.groupOptions(state).map {
                // Parked while the list is flat: a pick would move the check and change nothing.
                SessionFilterNode(id: "sessions.filter.group.\($0.rawValue)", title: W.name($0), checked: $0 == prefs.groupBy,
                                  disabled: SessionListPipeline.isFlat(prefs), kind: .action(.group($0)))
            }
            if let reorder = W.reorderTitle(state) {
                groupRows.append(SessionFilterNode(id: "sessions.filter.group.reorder-section", title: "", kind: .inline, children: [
                    SessionFilterNode(id: "sessions.filter.group.reorder", title: reorder, symbol: "line.3.horizontal",
                                      kind: .action(.reorderGroups)),
                ]))
            }
        }
        let group = SessionFilterNode(
            id: "sessions.filter.group", title: "Group By", subtitle: W.groupSubtitle(state), symbol: "rectangle.grid.1x2",
            kind: .submenu(single: true), children: groupRows)
        func detailId(_ detail: SessionRowDetail) -> String { detail == .time ? "time" : detail.rawValue }
        let detail = SessionFilterNode(
            id: "sessions.filter.detail", title: "Row Detail", subtitle: W.detailSubtitle(state), symbol: "text.alignleft",
            kind: .submenu(single: false),
            children: W.detailOptions(state).map {
                check("sessions.filter.detail.\(detailId($0))", W.name($0), prefs.shownDetail.contains($0), .detail($0))
            })
        let status = SessionFilterNode(
            id: "sessions.filter.status", title: "Status", subtitle: W.statusSubtitle(state), symbol: "circle.dashed",
            kind: .submenu(single: false),
            children: SessionStatus.allCases.map { s in
                let count = state.statusCounts[s] ?? 0
                let title = count > 0 ? "\(W.name(s)) (\(count))" : W.name(s)
                return check("sessions.filter.status.\(s.rawValue)", title, prefs.statusFilter.contains(s), .status(s))
            })
        var filter: [SessionFilterNode] = [status]
        if !state.openClaw {
            let newProject = SessionFilterNode(id: "sessions.filter.project.new", title: "New Project…", symbol: "folder.badge.plus",
                                               kind: .action(.newProject))
            var projectRows = state.projects.enumerated().map { index, entry in
                check("sessions.filter.project.\(index)", entry.displayName, prefs.projectFilter.contains(entry.key), .project(entry.key))
            }
            if projectRows.isEmpty {
                projectRows = [newProject]
            } else {
                projectRows.append(SessionFilterNode(id: "sessions.filter.project.create", title: "", kind: .inline, children: [newProject]))
            }
            let project = SessionFilterNode(id: "sessions.filter.project", title: "Project", subtitle: W.projectSubtitle(state), symbol: "folder",
                                            kind: .submenu(single: false), children: projectRows)
            filter.append(project)
        }
        if state.botCount > 1 {
            filter.append(check("sessions.filter.allbots", "All Bots", state.botFilter == nil, .allBots, symbol: "person.2"))
        }
        // [sessions-fresh] Bot Faces and Project Chats in Recent only under Group By Recent: the other groupings keep
        // their full rows and have no Recent. [projects-switch] Owner 2026-11-15 ("an option to hide bot faces"): Bot
        // Faces under Group By Project too, whose rows are Recent's.
        var faces: [SessionFilterNode] = []
        if prefs.recentRows, (!state.openClaw || state.botCount > 1) {
            faces.append(check("sessions.filter.faces", "Bot Faces", prefs.botFaces, .botFaces, symbol: "face.smiling"))
        }
        // [chats-projects] Projects (off by default) brings the projects back above Recent; Project Chats in Recent
        // shows only while it is on (with no projects above it, Recent holds every chat whatever it says).
        if !state.openClaw, SessionListPipeline.isFresh(prefs) {
            faces.append(check("sessions.filter.projects", "Projects", prefs.showProjects, .showProjects, symbol: "folder"))
            if prefs.showProjects {
                faces.append(check("sessions.filter.projectchats", "Project Chats in Recent", prefs.projectChatsInRecent,
                                   .projectChatsInRecent, symbol: "folder"))
            }
        }
        let showRows: [SessionFilterNode] = state.openClaw
            ? faces + [check("sessions.filter.archived", "Archived", prefs.showArchived, .archived, symbol: "archivebox"),
                       check("sessions.filter.runs", "Background Runs", state.showBackgroundRuns, .runs, symbol: "gearshape.2")]
            : faces + [check("sessions.filter.outside", "Outside Chats", state.showOutsideChats, .outside,
                             symbol: "bubble.left.and.bubble.right"),
                       check("sessions.filter.runs", "Background Runs", state.showBackgroundRuns, .runs, symbol: "gearshape.2"),
                       check("sessions.filter.archived", "Archived", prefs.showArchived, .archived, symbol: "archivebox")]
        filter.append(SessionFilterNode(
            id: "sessions.filter.show", title: "Show", subtitle: W.showSubtitle(state), symbol: "eye", kind: .submenu(single: false),
            children: showRows))
        let active = W.filtersActive(state)
        let last: SessionFilterNode
        switch end ?? self.end(state) {
        case .clear:
            last = SessionFilterNode(id: "sessions.filter.clear", title: "Clear Filters", symbol: "xmark.circle", disabled: !active,
                                     kind: .action(.clear))
        case .readAll:
            last = SessionFilterNode(id: "sessions.filter.readall", title: "Mark All as Read", symbol: "envelope.open",
                                     disabled: active || !state.hasUnread, kind: .action(.readAll))
        }
        let view = [sort, group, detail]
        var sections = [
            SessionFilterNode(id: "sessions.filter.view", title: "", kind: .inline, children: view),
            SessionFilterNode(id: "sessions.filter.filters", title: "Filter", kind: .inline, children: filter),
            SessionFilterNode(id: "sessions.filter.end", title: "", kind: .inline, children: [last]),
        ]
        // [openclaw-chats] The way into the sessions table, under everything else (selecting many chats lives there).
        if state.openClaw, state.manageSessions {
            sections.append(SessionFilterNode(id: "sessions.filter.manage-section", title: "", kind: .inline, children: [
                SessionFilterNode(id: "sessions.filter.manage", title: manageSessionsTitle, subtitle: manageSessionsSubtitle,
                                  symbol: "tablecells", kind: .action(.manageSessions)),
            ]))
        }
        return sections
    }
}

// MARK: - Applying a pick (§5.5, §5.6)

nonisolated enum SessionFilterApply {
    /// What a toggle or pick does to the choices. `homeBot`: the chip All Bots ✓ picks when it is turned off.
    /// Returns false for the rows that do something else (New Project…, Mark All as Read).
    @discardableResult
    static func apply(_ action: SessionFilterAction, to state: inout SessionFilterState, homeBot: String) -> Bool {
        switch action {
        case .sort(let value): state.prefs.sortBy = value
        case .group(let value):
            // Composable Chats <-> Projects scope: switching to Projects preserves the picked bot (Row 1 carries an
            // All Bots dropdown), while leaving a project page back to Chats clears the project filter.
            let was = state.prefs.pills
            state.prefs.groupBy = value
            if state.prefs.pills != was, state.prefs.pills == .bots {
                state.prefs.projectFilter = []
            }
        case .openClawGroup(let value):
            state.prefs.openClawGrouping = value
        case .detail(.preview) where state.prefs.recentRows: state.prefs.recentPreview.toggle()
        case .detail(let value): state.prefs.rowDetail.formSymmetricDifference([value])
        case .status(let value): state.prefs.statusFilter.formSymmetricDifference([value])
        case .project(let key): state.prefs.projectFilter.formSymmetricDifference([key])
        case .allBots: state.botFilter = state.botFilter == nil ? homeBot : nil
        case .runs: state.showBackgroundRuns.toggle()
        case .outside: state.showOutsideChats.toggle()
        case .snoozed: state.prefs.showSnoozed.toggle()
        case .archived: state.prefs.showArchived.toggle()
        case .botFaces: state.prefs.botFaces.toggle()
        case .projectChatsInRecent: state.prefs.projectChatsInRecent.toggle()
        case .showProjects: state.prefs.showProjects.toggle()
        case .clear: clear(&state)
        case .newProject, .readAll, .reorderGroups, .manageSessions: return false
        }
        return true
    }

    /// Clear Filters (`filter-apply.ts:22-29`): status, project and the chip's bot go off; Sort By, Group By,
    /// Row Detail and Show's choices (Bot Faces, Projects, Project Chats in Recent, Outside Chats, Background Runs,
    /// Archived) stay.
    static func clear(_ state: inout SessionFilterState) {
        clearStrip(&state)
        state.botFilter = nil
    }

    /// The strip's tap (`filter-strip.tsx:28-33`): status and project; the chip's bot stays.
    static func clearStrip(_ state: inout SessionFilterState) {
        state.prefs.statusFilter = []
        state.prefs.projectFilter = []
    }
}
