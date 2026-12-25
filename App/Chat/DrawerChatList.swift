import Foundation

/// The drawer's selection is local. Choosing a folder or searching here never changes the Sessions tab.
nonisolated enum DrawerChatFilter: String, CaseIterable, Sendable {
    case needsYou, working, unread, drafts, archived, otherApps, runs
}

@MainActor final class DrawerChatList {
    struct Result {
        var rows: [SessionSummary] = []
        var counts: [DrawerChatFilter: Int] = [:]
        var globalNeeds = 0
        var searching = false
        var failed = false
        var empty: String?
        var manualAvailable = false
    }

    var onChange: (() -> Void)?
    private weak var store: SessionStore?
    private var archiveTask: Task<Void, Never>?
    private var searchTask: Task<Void, Never>?
    private var query = ""
    private var owners: [String] = []
    private var batch = SessionStore.SearchBatch()
    private var retryArchive = false

    isolated deinit {
        archiveTask?.cancel()
        searchTask?.cancel()
    }

    /// Call when closing a drawer kept for reuse, or when leaving the account.
    func cancel() {
        stopSearch()
        archiveTask?.cancel()
        archiveTask = nil
        retryArchive = false
        store = nil
    }

    /// A write targeting a search-only row must use that exact profile's record.
    func raw(_ chat: SessionSummary) -> SidebarSessionRow? {
        batch.raw[Self.id(chat)]
    }

    /// Unlike live rows, older full-text results do not receive store updates after an edit.
    func invalidate(_ chat: SessionSummary) {
        guard batch.details[Self.id(chat)] != nil else { return }
        stopSearch()
        onChange?()
    }

    /// The error state's Try Again button. The next paint restarts only the reads the scope still needs.
    func retry() {
        stopSearch()
        if let store, case .failed = store.archivedLoadState { retryArchive = true }
        if let store, case .failed = store.loadState { store.readInFull() }
        onChange?()
    }

    func load(app: AppModel, profile: String?, projectKey: String?, currentID: String?, currentProfile: String? = nil,
              filter: DrawerChatFilter?, sort: SessionSortBy, query: String, hidden: Set<String>) -> Result {
        guard let store = app.sessionStore, store.account.id == app.account?.id else {
            cancel()
            return Result(empty: SessionsLoadWords.loading)
        }
        return load(store: store, botIDs: app.bots.map(\.id), profile: profile, projectKey: projectKey,
                    currentID: currentID, currentProfile: currentProfile, filter: filter, sort: sort, query: query, hidden: hidden)
    }

    /// A project includes its other bots. At the top level nil means all bots on *this* gateway.
    func load(store: SessionStore, botIDs: [String] = [], profile: String? = nil, projectKey: String? = nil,
              currentID: String? = nil, currentProfile: String? = nil, filter: DrawerChatFilter? = nil,
              sort: SessionSortBy = .updated, query: String = "", hidden: Set<String> = []) -> Result {
        if self.store !== store {
            cancel()
            self.store = store
        }
        if store.account.isOpenClaw {
            let keep = currentProfile.map { SessionStripRules.sameBot($0, profile ?? "default") } ?? true
            let rows = SessionStripRules.phoneChats(bot: nil, sessions: store.sessionsOutsideKeptProjects(keeping: keep ? currentID : nil),
                                                    profile: profile ?? "default", hidden: hidden)
            return Result(rows: rows)
        }
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let bot = projectKey == nil ? profile : nil
        let sources = filter == .otherApps || filter == .runs
        let needsArchive = filter == .archived || sources || projectKey != nil || !text.isEmpty
        if needsArchive { requestArchive(store) }
        let catalog = Catalog(store: store, includingSources: sources, searching: !text.isEmpty)
        search(text, store: store, bot: bot, botIDs: botIDs, known: catalog.rows)
        var result = catalog.select(store: store, bot: bot, project: projectKey, currentID: currentID,
                                    currentProfile: currentProfile, filter: filter, sort: sort, hidden: hidden, text: text, batch: batch)
        let archiveLoading = needsArchive && (archiveTask != nil || store.archivedLoadState == .loading)
        let archiveFailed = needsArchive && store.archivedLoadState.failedToLoad
        result.searching = searchTask != nil || archiveLoading
        result.failed = batch.failed || archiveFailed
        if result.rows.isEmpty {
            if !text.isEmpty {
                result.empty = SessionsSearchWords.empty(query: text, searching: result.searching, failed: result.failed).text
            } else if archiveLoading {
                result.empty = SessionsLoadWords.loading
            } else if archiveFailed {
                result.empty = SessionsLoadWords.archivedTitle
            } else if filter != .archived && !store.holdsRows && store.loadState == .loading {
                result.empty = SessionsLoadWords.loading
            } else if filter != .archived && !store.holdsRows && store.loadState.failedToLoad {
                result.failed = true
                result.empty = SessionsLoadWords.chatsTitle
            } else {
                switch filter {
                case .needsYou: result.empty = "No chats need your input."
                case .working: result.empty = "No chats are working."
                case .unread: result.empty = "No unread chats."
                case .drafts: result.empty = "No drafts or undelivered messages."
                case .archived: result.empty = projectKey == nil ? "No archived chats." : "No completed chats."
                case .otherApps: result.empty = "No chats from other apps."
                case .runs: result.empty = "No background or scheduled runs."
                case nil: result.empty = projectKey == nil ? "No other chats yet." : "No recent chats in this project."
                }
            }
        }
        return result
    }

    private func requestArchive(_ store: SessionStore) {
        guard archiveTask == nil, store.archivedLoadState == .idle || retryArchive else { return }
        retryArchive = false
        archiveTask = Task { [weak self] in
            guard !Task.isCancelled else { return }
            if store.archivedLoadState == .idle || store.archivedLoadState.failedToLoad {
                await store.loadArchived()
            }
            guard !Task.isCancelled, self?.store === store else { return }
            self?.archiveTask = nil
            self?.onChange?()
        }
    }

    private func stopSearch() {
        searchTask?.cancel()
        searchTask = nil
        query = ""
        owners = []
        batch = SessionStore.SearchBatch()
    }

    /// Resolve missing rows before displaying them. Full-text hits alone cannot establish folder,
    /// visibility or archive membership. Scrolling, live changes and sorting reuse this same search.
    private func search(_ text: String, store: SessionStore, bot: String?, botIDs: [String], known: [SessionSummary]) {
        if text.isEmpty {
            if !query.isEmpty { stopSearch() }
            return
        }
        let profiles: [String]
        if let bot {
            profiles = [bot.isEmpty ? "default" : bot]
        } else {
            let ids = Set(botIDs).union(known.map(\.profile)).union(store.projectsByProfile.keys)
            profiles = Set(ids.map { $0.isEmpty ? "default" : $0 }).sorted()
        }
        guard text != query || profiles != owners else { return }
        stopSearch()
        query = text
        owners = profiles
        let keys = Set(known.map(Self.id))
        searchTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            let receive: @MainActor (SessionStore.SearchBatch) -> Void = { [weak self] value in
                guard !Task.isCancelled, let self, self.store === store, self.query == text, self.owners == profiles else { return }
                self.batch = value
                self.onChange?()
            }
            let answer = await store.progressiveSearch(text, profiles: profiles, known: keys, publish: receive)
            guard !Task.isCancelled else { return }
            self?.searchTask = nil
            receive(answer)
        }
    }

    private static func id(_ row: SessionSummary) -> String {
        SessionStore.writeKey(id: row.id, profile: row.profile)
    }

    /// Sources excluded by the Sessions tab's visibility switches are still available when explicitly
    /// opened here. Do not toggle those switches: they also change push notification registration.
    @MainActor private struct Catalog {
        var rows: [SessionSummary]
        var runs = Set<String>()
        var lineage: [String: String] = [:]

        init(store: SessionStore, includingSources: Bool, searching: Bool) {
            rows = store.sessions + store.archivedSessions
            if includingSources { rows += store.messagingSessions + store.cronSessions }
            guard includingSources || searching || store.showBackgroundRuns else { return }
            var known: Set<String> = includingSources ? Set(rows.map(DrawerChatList.id)) : []
            let archivedKeys: Set<String> = includingSources
                ? Set(store.archivedRows.map { SessionStore.writeKey(id: $0.id, profile: $0.profile) }) : []
            // Messaging and cron slices may still have a row until the next gateway refresh.
            if !archivedKeys.isEmpty {
                for index in rows.indices where rows[index].outside && archivedKeys.contains(DrawerChatList.id(rows[index])) {
                    rows[index].archived = true
                }
            }
            for raw in store.recentPool + store.messaging + store.cron + store.archivedRows {
                let key = SessionStore.writeKey(id: raw.id, profile: raw.profile)
                if searching { lineage[key] = raw.lineageRootId }
                let run = SessionRules.isBackgroundRun(raw) || SessionStore.isScheduledRun(raw)
                if run { runs.insert(key) }
                guard includingSources, run || ChatSource.isMessaging(raw.source), !SessionRules.isBotChat(raw),
                      !store.leaving.contains(key), known.insert(key).inserted else { continue }
                var row = store.shortcutSummary(raw)
                row.archived = row.archived || archivedKeys.contains(key)
                row.outside = true
                rows.append(row)
            }
        }

        func select(store: SessionStore, bot: String?, project: String?, currentID: String?, currentProfile: String?,
                    filter: DrawerChatFilter?, sort: SessionSortBy, hidden: Set<String>, text: String, batch: SessionStore.SearchBatch) -> Result {
            let now = Date()
            let away = store.keptProjects
            let archived = store.archivedProjects
            let pins = project.flatMap { store.projectPinKeys[$0] } ?? []
            let rule = project.flatMap { store.projectAutoDoneRules[$0] }
            let hasProjectRules = project != nil || !away.isEmpty || !archived.isEmpty
            var result = Result(manualAvailable: !store.device.chatOrder.isEmpty)
            var seen = Set<String>()
            var snippets = [String: String]()
            for hit in batch.hits {
                snippets[SessionStore.writeKey(id: hit.sessionId, profile: hit.profile)] = hit.snippet
            }
            var selected: [SessionSummary] = []
            for var row in rows + batch.details.values {
                let key = DrawerChatList.id(row)
                guard seen.insert(key).inserted, !store.leaving.contains(key), !hidden.contains(row.id),
                      !row.title.hasPrefix("Task: ") else { continue }
                let folder = hasProjectRules ? store.projectKeyFor(row) : SessionProjects.homeKey
                let run = runs.contains(key) || !SessionList.isVisible(row) || batch.raw[key].map(SessionRules.isBackgroundRun) == true
                let external = run || ChatSource.isMessaging(row.source)
                if !external, !archived.contains(folder), SessionListPipeline.matches(.needsYou, row) {
                    result.globalNeeds += 1
                }
                if let bot, !SessionStripRules.sameBot(row.profile, bot) { continue }
                if let project {
                    guard folder == project else { continue }
                    row.projectPinned = pins.contains(SessionListPipeline.key(row))
                } else if archived.contains(folder) {
                    continue
                } else if away.contains(folder), row.status != .needsInput {
                    // Two bots can have the same session id. Only the one on screen stays visible.
                    guard row.id == currentID, let currentProfile, SessionStripRules.sameBot(row.profile, currentProfile) else { continue }
                }
                let done = project == nil ? row.archived :
                    SessionListPipeline.isDoneOnProject(row, rule: rule, pinnedHere: row.projectPinned, keepNew: [], now: now)
                if external {
                    let kind: DrawerChatFilter = run ? .runs : .otherApps
                    result.counts[kind, default: 0] += 1
                    guard filter == kind else { continue }
                } else if done {
                    result.counts[.archived, default: 0] += 1
                    guard filter == .archived || (filter == nil && !text.isEmpty) else { continue }
                } else {
                    var matches = filter == nil
                    func count(_ kind: DrawerChatFilter, if included: Bool) {
                        guard included else { return }
                        result.counts[kind, default: 0] += 1
                        if kind == filter { matches = true }
                    }
                    count(.needsYou, if: SessionListPipeline.matches(.needsYou, row, onProjectPage: project != nil))
                    count(.working, if: SessionListPipeline.matches(.working, row, onProjectPage: project != nil))
                    count(.unread, if: SessionListPipeline.matches(.new, row, onProjectPage: project != nil))
                    count(.drafts, if: row.pending != nil || row.status == .draft)
                    guard matches else { continue }
                }
                if !text.isEmpty {
                    if let snippet = snippets[key] {
                        row.searchSnippet = SessionSearch.matchSnippet(snippet, query: text)
                    } else if !SessionSearch.matches(row, query: text, cwd: row.cwd, lineageRoot: lineage[key]) {
                        continue
                    }
                }
                selected.append(row)
            }
            result.rows = SessionListPipeline.sort(selected, by: sort)
            if sort == .manual {
                result.rows = SessionManualOrder.ordered(result.rows, id: SessionListPipeline.key, by: store.device.chatOrder)
            }
            return result
        }
    }
}

private extension SessionsLoadState {
    var failedToLoad: Bool {
        if case .failed = self { return true }
        return false
    }
}
