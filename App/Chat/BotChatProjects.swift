import Foundation

/// A project belongs in the drawer of each bot that holds it, starts new chats by default,
/// or has a visible conversation in it. The project's chats span all those bots.
nonisolated struct BotChatProject: Equatable {
    let entry: SessionProjectEntry
    let chats: [SessionSummary]
    let botCount: Int

    var summary: String {
        let count = chats.count == 1 ? "1 chat" : "\(chats.count) chats"
        return botCount > 1 ? "\(count) · \(botCount) bots" : count
    }

    /// A chat in a shared folder can make a bot a participant before that bot has the
    /// project. Starting a chat from the drawer must never create a project for it.
    @MainActor static func startFolder(_ key: String, profile: String, store: SessionStore) -> String? {
        guard !store.account.isOpenClaw, !store.archivedProjects.contains(key) else { return nil }
        let holders = store.projectHolders(key: key)
        let own = holders.first { SessionStripRules.sameBot($0.profile, profile) }
        guard let project = own?.project, !project.root.isEmpty else { return nil }
        return project.root
    }

    /// Do not inherit the bot, search, or status filters from the Sessions tab. As on a project
    /// page, chats kept in the project are available only after the user chooses that project.
    @MainActor static func list(for profile: String?, store: SessionStore, sessions: [SessionSummary],
                                hidden: Set<String>, order: [String], showArchived: Bool = false) -> [Self] {
        guard !store.account.isOpenClaw, !store.projectsByProfile.isEmpty else { return [] }
        func normalized(_ id: String) -> String { id.isEmpty ? "default" : id }
        var members: [String: Set<String>] = [:]
        for (holder, projects) in store.projectsByProfile {
            for project in projects {
                let key = SessionProjects.key(project, profile: holder)
                members[key, default: []].insert(normalized(holder))
            }
        }

        var byProject: [String: [SessionSummary]] = [:]
        var newest: [String: Double] = [:]
        var states: [String: Set<SessionProjectState>] = [:]
        for chat in sessions where SessionStripRules.isPhoneChat(chat, hidden: hidden) {
            let key = store.projectKeyFor(chat)
            guard key != SessionProjects.homeKey else { continue }
            members[key, default: []].insert(normalized(chat.profile))
            byProject[key, default: []].append(chat)
            newest[key] = max(newest[key] ?? -.infinity, SessionListPipeline.recency(chat))
            states[key, default: []].formUnion(SessionProjectState.of(chat))
        }

        let entries = SessionProjects.entries(store.projectsByProfile, order: order).filter { entry in
            if let choice = store.projectBotChoice(entry.key), choice != ProjectDefaultBot.ask {
                members[entry.key, default: []].insert(normalized(choice))
            }
            return profile.map { members[entry.key]?.contains(normalized($0)) == true } ?? true
        }
        let pills = SessionProjects.pillEntries(entries, newest: newest, order: store.device.projectOrder,
                                                 favorites: store.favoriteProjects, states: states, archived: store.archivedProjects, showArchived: showArchived)
        return SessionManualOrder.ordered(pills, id: { $0.key }, by: store.device.projectPillOrder).map { pill in
            let chats = (byProject[pill.key] ?? []).sorted { SessionListPipeline.recency($0) > SessionListPipeline.recency($1) }
            return Self(entry: pill.entry, chats: chats, botCount: members[pill.key]?.count ?? 0)
        }
    }
}
