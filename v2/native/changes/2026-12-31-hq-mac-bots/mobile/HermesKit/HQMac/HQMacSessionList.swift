// The Sessions list of the Bots on the person's own Mac: the one Hermes Bots have. Their account speaks OpenClaw's
// language, so what asks "is this OpenClaw?" to choose a layout asks here instead.

import Foundation

nonisolated enum HQMacSessionList {
    /// A Bot's own chat stands on the Bots list, as a Hermes Bot's does. The store goes on knowing its row.
    static func hidingMain(_ rows: [SidebarSessionRow]) -> [SidebarSessionRow] {
        rows.map { row in
            guard row.openClawMain == true else { return row }
            var row = row
            row.hidden = true
            return row
        }
    }

    /// Chats put aside until later leave every pile, and stand last under one row while there are any. A chat that asks
    /// something never waits.
    static func laid(_ input: SessionListInput, _ groups: (SessionListInput) -> [SessionGroup]) -> [SessionGroup] {
        let away = input.live.filter { $0.isSnoozed(at: input.now) && $0.status != .needsInput }
        guard !away.isEmpty else { return groups(input) }
        var rest = input
        let keys = Set(away.map(SessionListPipeline.key))
        rest.live.removeAll { keys.contains(SessionListPipeline.key($0)) }
        // A project's page and Filter › Status show every chat they are asked for.
        guard input.prefs.statusFilter.isEmpty, input.prefs.projectFilter.intersection(input.projects.map { $0.key }).isEmpty else { return groups(input) }
        let shown = away.filter { input.botFilter == nil || $0.profile == input.botFilter }
        guard !shown.isEmpty, input.statusChip == nil else { return groups(rest) }
        let id = SessionListPipeline.openClawSnoozedId
        let rows = shown.sorted { ($0.lastActive ?? .distantPast) > ($1.lastActive ?? .distantPast) }
        var group = SessionGroup(id: id, title: "Snoozed", sessions: rows, total: rows.count, newest: rows.first?.lastActive)
        group.unread = rows.count(where: \.unread)
        group.latestTitle = rows.first.map { SessionListPipeline.title($0) }
        if !input.openGroups.contains(id) {
            group.collapsed = true
            group.sessions = []
        }
        return groups(rest) + [group]
    }
}

extension SessionStore {
    func hqHidingMain(_ rows: [SidebarSessionRow]) -> [SidebarSessionRow] {
        account.isHQ ? HQMacSessionList.hidingMain(rows) : rows
    }

    /// The listed chats. A scheduled run of a Bot on the person's Mac is among them while it asks something: nobody
    /// would look for it under Other Apps.
    var hqLive: [SessionSummary] {
        guard account.isHQ else { return sessions }
        let listed = Set(sessions.map(SessionListPipeline.key))
        return sessions + cronSessions.filter { $0.status == .needsInput && !listed.contains(SessionListPipeline.key($0)) }
    }

    /// Search finds a Bot's own chat also where the list leaves it to the Bots tab. Nil: not a Mac's account.
    func hqMainChats(_ bots: [Bot]) -> [SessionSummary]? {
        account.isHQ ? SessionBotChatRows.rows(bots, mode: .mixed) : nil
    }

    func hqLeft(_ runs: [SessionSummary]) -> [SessionSummary] {
        account.isHQ ? runs.filter { $0.status != .needsInput } : runs
    }

    func hqGroups(_ input: SessionListInput) -> [SessionGroup] {
        account.isHQ ? HQMacSessionList.laid(input) { SessionListPipeline.groups($0) } : SessionListPipeline.groups(input)
    }

    /// The phone knows the Mac's projects, or knew them when it was last here.
    var hqHasProjects: Bool {
        guard account.isHQ else { return true }
        guard let client = client as? OpenClawGatewayClient, client.openClawHandshake.isPopulated else {
            return projectsByProfile.values.contains { !$0.isEmpty }
        }
        return client.hqCan("projects.list")
    }
}
