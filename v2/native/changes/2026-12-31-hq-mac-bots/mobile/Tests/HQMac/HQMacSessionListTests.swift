// The Sessions list of the Bots on the person's Mac is the one Hermes Bots have: the same sections for the same chats.

import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("The Sessions list of your Mac's Bots", .serialized) struct SessionList {
    private nonisolated static let now = Date(timeIntervalSince1970: 1_790_000_000)

    private func chat(_ id: String, _ minutes: Double, _ change: (inout SessionSummary) -> Void = { _ in }) -> SessionSummary {
        var row = SessionSummary(id: id, profile: "otto", title: id, preview: nil, lastActive: Self.now.addingTimeInterval(-minutes * 60),
                                 source: "desktop", unread: false, isRunning: false)
        change(&row)
        return row
    }

    @Test func theSameChatsStandInTheSameSectionsAsForHermes() {
        let input = SessionListInput(live: [
            chat("ask", 5) { $0.status = .needsInput }, chat("new", 6) { $0.unread = true }, chat("pinned", 90) { $0.pinned = true },
            chat("today", 30), chat("old", 60 * 24 * 40),
        ], now: Self.now)
        #expect(HQMacSessionList.laid(input) { SessionListPipeline.groups($0) } == SessionListPipeline.groups(input))
    }

    @Test func chatsPutAsideStandLastAndFolded() throws {
        let later = Self.now.addingTimeInterval(3600)
        var input = SessionListInput(live: [
            chat("today", 30), chat("later", 5) { $0.openClawSnoozedUntil = later; $0.pinned = true; $0.unread = true },
            chat("asks", 7) { $0.openClawSnoozedUntil = later; $0.status = .needsInput },
        ], now: Self.now)
        func laid() -> [SessionGroup] { HQMacSessionList.laid(input) { SessionListPipeline.groups($0) } }
        var groups = laid()
        let last = try #require(groups.last)
        #expect(last.title == "Snoozed" && last.collapsed && last.sessions.isEmpty && last.total == 1)
        #expect(!groups.dropLast().flatMap(\.sessions).contains { $0.id == "later" })
        #expect(groups.dropLast().flatMap(\.sessions).contains { $0.id == "asks" }, "a chat that asks something never waits")
        input.openGroups = [last.id]
        groups = laid()
        #expect(groups.last?.sessions.map(\.id) == ["later"])
        input.statusChip = .new
        #expect(!laid().contains { $0.id == last.id })
        input.statusChip = nil
        input.live.removeAll { $0.id == "later" }
        #expect(!laid().contains { $0.id == last.id })
    }

    private nonisolated static func row(_ key: String, _ title: String, _ more: [String: JSONValue] = [:]) -> JSONValue {
        .object(["key": .string(key), "sessionId": .string("s-" + key), "agentId": "otto", "displayName": .string(title),
                 "updatedAt": .number(Date().timeIntervalSince1970 * 1000), "unread": false].merging(more) { $1 })
    }

    private func open(_ mac: TalkingMac, hq: Bool = true) async throws -> (SessionStore, OpenClawGatewayClient) {
        mac.on("sessions.list") { _ in
            .ok(["sessions": [
                Self.row("agent:otto:main", "", ["unread": true]), Self.row("agent:otto:hq-1", "Garden plan"),
                Self.row("agent:otto:hq-2", "Paint colors", ["unread": true]),
            ]])
        }
        let client = mac.client(hq: hq)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast, autoStart: false)
        store.start()
        await store.refresh()
        try #require(store.row(for: "agent:otto:hq-1") != nil)
        return (store, client)
    }

    @Test func aBotsOwnChatStandsOnTheBotsListOnly() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let (store, client) = try await open(mac)
        defer { store.stop(); client.shutdown() }
        #expect(Set(store.sessions.map(\.id)) == ["agent:otto:hq-1", "agent:otto:hq-2"])
        let listed = store.listGroups().flatMap { $0.sessions }
        #expect(!listed.contains { $0.isMainChat })
        #expect(store.unreadCount == 1, "the Bots tab counts the Bot's own chat")
        #expect(store.row(for: "agent:otto:main") != nil, "the app still knows it")
        #expect(!client.account.isStockOpenClaw)
    }

    /// At launch the list is asked for just before the connection is up. That question is lost; the list still comes.
    @Test func aListAskedForTooEarlyIsAskedForAgain() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let asked = Locked(0)
        mac.on("sessions.list") { _ in
            asked.mutate { $0 += 1 }
            return asked.value < 3 ? .no("UNAVAILABLE", "Not yet.") : .ok(["sessions": [Self.row("agent:otto:hq-1", "Garden plan")]])
        }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), autoStart: false)
        defer { store.stop() }
        store.start()
        let early = Task { await store.refresh() }
        defer { early.cancel() }
        #expect(await BotsTest.waitUntil(.seconds(5)) { asked.value == 1 })
        // The connection is up while that read still tries.
        store.reconnectShare = ReconnectShare()
        client.hqYield("gateway.ready", session: "", payload: [:])
        #expect(await BotsTest.waitUntil(.seconds(8)) { store.row(for: "agent:otto:hq-1") != nil }, "asked \(asked.value) times")
    }

    @Test func anOpenClawAccountKeepsItsOwnList() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let (store, client) = try await open(mac, hq: false)
        defer { store.stop(); client.shutdown() }
        #expect(store.sessions.contains(where: \.isMainChat) && client.account.isStockOpenClaw)
        #expect(store.listGroups().first?.id == "oc-main")
        #expect(store.hqHasProjects && store.hqMainChats([]) == nil)
        _ = try? await store.projects(for: "otto")
        #expect(mac.seen("projects.list").isEmpty)
    }

    @Test func theFilterOffersWhatTheMacHas() {
        func rows(_ state: SessionFilterState) -> String {
            func all(_ nodes: [SessionFilterNode]) -> [String] { nodes.flatMap { [$0.title] + all($0.children) } }
            return all(SessionFilterMenuModel.nodes(state)).joined(separator: "|")
        }
        let hermes = rows(SessionFilterState(botCount: 2))
        let now = rows(SessionFilterState(botCount: 2, noOutsideChats: true))
        let old = rows(SessionFilterState(botCount: 2, noOutsideChats: true, noProjects: true))
        #expect(hermes.contains("Outside Chats") && !now.contains("Outside Chats") && now.contains("Project"))
        #expect(!old.contains("Project"), "an HQ from before projects")
    }
} }
