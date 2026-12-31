// Projects of the Bots on the person's Mac: a name chats are kept under, for every Bot. The app keeps the made-up folder
// it knows them by to itself.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Projects on your Mac", .serialized) struct Projects {
    private nonisolated static let side = "agent:otto:hq-1"
    private nonisolated static let words = ["projects.list", "projects.create", "projects.update", "projects.delete", "sessions.branch"]

    /// A Mac with two projects and two chats, that does what it is told.
    nonisolated final class Kept: Sendable {
        let projects = Locked<[(id: String, name: String)]>([("p-1", "House"), ("p-2", "Reading")])
        let places = Locked<[String: String]>(["agent:otto:hq-1": "p-1"])

        func install(_ mac: TalkingMac) {
            mac.on("agents.list") { _ in
                .ok(["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "phone": "full"], ["id": "ivy", "name": "ivy", "phone": "full"]]])
            }
            mac.on("sessions.list") { [self] _ in
                .ok(["sessions": .array([("otto", "agent:otto:main", "Main"), ("otto", "agent:otto:hq-1", "Garden plan"), ("ivy", "agent:ivy:hq-2", "Paint colors")].map { bot, key, title in
                    var row: [String: JSONValue] = ["key": .string(key), "sessionId": .string("s-" + key), "agentId": .string(bot), "displayName": .string(title),
                                                    "updatedAt": .number(Date().timeIntervalSince1970 * 1000), "unread": false]
                    if let project = places.value[key] { row["projectId"] = .string(project) }
                    return .object(row)
                })])
            }
            mac.on("projects.list") { [self] _ in
                .ok(["projects": .array(projects.value.map { ["id": .string($0.id), "name": .string($0.name), "chatCount": 1] })])
            }
            mac.on("projects.create") { [self] params in
                let name = params["name"]?.string ?? ""
                guard !projects.value.contains(where: { $0.name == name }) else { return .no("CONFLICT", "You already have a project with this name.") }
                projects.mutate { $0.append(("p-3", name)) }
                return .ok(["project": ["id": "p-3", "name": .string(name), "chatCount": 0]])
            }
            mac.on("projects.update") { [self] params in
                projects.mutate { all in all = all.map { $0.id == params["id"]?.string ? ($0.id, params["name"]?.string ?? "") : $0 } }
                return .ok(["project": ["id": params["id"] ?? "", "name": params["name"] ?? ""]])
            }
            mac.on("projects.delete") { [self] params in
                projects.mutate { $0.removeAll { $0.id == params["id"]?.string } }
                places.mutate { $0 = $0.filter { $0.value != params["id"]?.string } }
                return .ok(["ok": true])
            }
            mac.on("sessions.patch") { [self] params in
                if let project = params["projectId"] { places.mutate { $0[params["key"]?.string ?? ""] = project.string } }
                return .ok(["ok": true, "key": params["key"] ?? ""])
            }
            mac.on("sessions.create") { [self] params in
                if let project = params["projectId"]?.string, !projects.value.contains(where: { $0.id == project }) { return .no("NOT_FOUND", "This project was deleted.") }
                return .ok(["ok": true, "key": params["key"] ?? "agent:otto:hq-new", "sessionId": "s-new"])
            }
        }
    }

    private func start(_ mac: TalkingMac, _ kept: Kept = Kept()) async throws -> (SessionStore, OpenClawGatewayClient) {
        kept.install(mac)
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast, autoStart: false)
        store.start()
        await store.refresh()
        try #require(store.row(for: Self.side) != nil)
        _ = try await store.projects(for: "otto", refresh: true)
        _ = try await store.projects(for: "ivy", refresh: true)
        return (store, client)
    }

    private func summary(_ store: SessionStore) throws -> SessionSummary { try #require(store.sessions.first { $0.id == Self.side }) }

    /// Nothing the app sends or shows may name the made-up folder.
    private func noFolder(_ mac: TalkingMac) {
        for method in ["sessions.create", "sessions.patch", "projects.create", "projects.update", "projects.delete", "chat.send"] {
            for call in mac.seen(method) {
                #expect(call["cwd"] == nil && !((try? call.encoded()).map { String(decoding: $0, as: UTF8.self) } ?? "").contains("hq-projects"), "\(method)")
            }
        }
        #expect(mac.seen("files.mkdir").isEmpty && mac.seen("agents.files.set").isEmpty)
    }

    @Test func oneListForEveryBotAndItsChatsUnderThem() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        #expect(mac.seen("projects.list").count == 1, "both Bots' lists are one question")
        let entries = store.projectEntries()
        #expect(entries.map(\.displayName) == ["House", "Reading", "Home"], "\(entries)")
        #expect(entries.allSatisfy { $0.pathSuffix == nil })
        #expect(entries.first { $0.matches("house") }?.label == "House" && !entries.contains { $0.matches("hq-projects") })
        var row = try summary(store)
        row.title = "Garden"
        #expect(!SessionSearch.matches(row, query: "projects/", cwd: "/hq-projects/p-1") && SessionSearch.matches(row, query: "projects/", cwd: "/Users/me/projects/a"))
        #expect(store.project(of: try summary(store))?.label == "House")
        store.setView { $0.pills = .projects }
        let groups = store.listGroups()
        #expect(groups.contains { $0.title == "House" && $0.total == 1 } && groups.contains { $0.title == "Reading" }, "\(groups.map(\.title))")
        #expect(store.moveTargets(for: try summary(store))?.map(\.label) == ["Reading"])
        #expect(BotChatProject.startFolder("/hq-projects/p-2", profile: "ivy", store: store) == "/hq-projects/p-2", "a draft can be put in one")
        #expect(BotChatProject.list(for: "ivy", store: store, sessions: store.sessions, hidden: [], order: ["otto", "ivy"]).first { $0.entry.label == "House" }?.summary == "1 chat",
                "every Bot may use it, one has a chat in it")
        #expect(ProjectSheets.canStartChat(store: store, key: "/hq-projects/p-2", hasBots: true))
        mac.stop()
        #expect(await BotsTest.waitUntil(.seconds(10)) { client.connectionState != .ready })
        #expect(ProjectSheets.canStartChat(store: store, key: "/hq-projects/p-2", hasBots: true), "what is written there waits")
    }

    @Test func aProjectIsMadeNamedAndDeletedWithOneCallEach() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        let made = try await store.createProject(name: " Trips ", folder: "", profile: "otto")
        #expect(made.label == "Trips" && mac.seen("projects.create") == [["name": "Trips"]])
        #expect(Set(store.projectHolders(key: made.root).map(\.profile)) == ["otto", "ivy"], "it is every Bot's at once")
        await #expect(throws: (any Error).self) { _ = try await store.createProject(name: "House", folder: "", profile: "otto") }
        try await store.renameProject(key: made.root, to: "Journeys")
        #expect(mac.seen("projects.update") == [["id": "p-3", "name": "Journeys"]])
        #expect(store.projectEntries().contains { $0.label == "Journeys" })
        try await store.deleteProject(key: made.root)
        #expect(mac.seen("projects.delete") == [["id": "p-3"]])
        #expect(!store.projectEntries().contains { $0.label == "Journeys" })
        noFolder(mac)
    }

    @Test func aChatMovesInAndOut() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        try await store.move(try summary(store), to: HQMacProjects.project(key: "/hq-projects/p-2", label: "Reading"))
        #expect(store.project(of: try summary(store))?.label == "Reading")
        try await store.move(try summary(store), to: HQMacProjects.none)
        #expect(store.project(of: try summary(store)) == nil)
        let version = JSONValue.string("s-" + Self.side)
        #expect(mac.seen("sessions.patch") == [["key": .string(Self.side), "expectedSessionId": version, "projectId": "p-2"],
                                               ["key": .string(Self.side), "expectedSessionId": version, "projectId": .null]])
    }

    @Test func aDeletionOnAnotherDeviceArrives() async throws {
        let mac = try await TalkingMac(extra: Self.words), kept = Kept()
        defer { mac.stop() }
        let (store, client) = try await start(mac, kept)
        defer { store.stop(); client.shutdown() }
        store.setView { $0.pills = .projects; $0.projectFilter = ["/hq-projects/p-1"] }
        #expect(store.effectiveProjects.count == 1)
        kept.projects.mutate { $0.removeFirst() }
        kept.places.set([:])
        mac.event("projects.changed", [:])
        #expect(await BotsTest.waitUntil(.seconds(10)) { store.effectiveProjects.isEmpty })
    }

    @Test func anOlderHQHasNoProjects() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        Kept().install(mac)
        mac.on("sessions.list") { _ in .ok(["sessions": [["key": .string(Self.side), "sessionId": "s-1", "agentId": "otto", "displayName": "Garden plan", "updatedAt": 1_790_000_000_000]]]) }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast, autoStart: false)
        defer { store.stop(); client.shutdown() }
        store.setView { $0.pills = .projects }
        store.start()
        await store.refresh()
        #expect(!store.hqHasProjects && !store.hqCanBranch)
        _ = try? await store.projects(for: "otto", refresh: true)
        #expect(mac.seen("projects.list").isEmpty && store.view.pills == .bots, "no empty page of projects")
    }

    @Test func branchingNamesTheNewChat() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        mac.on("sessions.branch") { .ok(["ok": true, "key": $0["newKey"] ?? ""]) }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        #expect(store.hqCanBranch)
        let made = try await store.branch(try summary(store))
        let sent = try #require(mac.seen("sessions.branch").first)
        #expect(sent["key"]?.string == Self.side && sent["newKey"]?.string == made.storedId && made.storedId.hasPrefix("agent:otto:hq-"))
    }

    // MARK: New chats

    private func newChat(_ client: OpenClawGatewayClient, in project: String) -> LiveChatSession {
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: nil, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.menus.cwd = HQMacProjects.folder(project)
        return chat
    }

    @Test func aMessageWrittenOfflineKeepsItsProject() async throws {
        let mac = try await TalkingMac(extra: Self.words), kept = Kept()
        defer { mac.stop() }
        let (store, client) = try await start(mac, kept)
        defer { store.stop(); HQMacOutbox.shared.purge(accountId: client.account.id); client.shutdown() }
        let account = client.account.id
        mac.away(true)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState != .ready })
        for (project, bot) in [("p-1", "first"), ("p-2", "second")] {
            HQMacOutbox.shared.add(HQMacSend(id: HQMac.newSendId(), chat: nil, session: nil, place: UUID().uuidString.lowercased(), profile: "otto",
                                             project: project, text: bot, shown: bot, written: Date()), account: account)
        }
        #expect(HQMacOutbox.stored(accountId: account).map(\.project) == ["p-1", "p-2"], "also over a restart")
        kept.projects.mutate { $0.removeAll { $0.id == "p-2" } }
        mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { mac.seen("chat.send").count == 2 })
        #expect(Set(mac.seen("chat.send").compactMap { $0["message"]?.string }) == ["first", "second"], "a deleted project loses no message")
        let created = mac.seen("sessions.create").map { $0["projectId"]?.string }
        #expect(created.count == 3 && created.contains("p-1") && created.contains("p-2") && created.contains(nil), "\(created)")
        noFolder(mac)
    }

    @Test func aMessageKeptByAnEarlierVersionStillReads() throws {
        let old = #"{"id":"a","place":"b","profile":"otto","text":"hi","shown":"hi","attachments":[],"written":0}"#
        #expect(try JSONDecoder().decode(HQMacSend.self, from: Data(old.utf8)).project == nil)
    }

    @Test func aChatNeverShowsTheMadeUpFolder() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        let chat = newChat(client, in: "p-1")
        #expect(chat.workingDirectory == nil && chat.completionFolder == nil && chat.menus.cwd != nil)
        chat.menus.cwd = "/Users/me/Projects/demo"
        #expect(chat.workingDirectory == "/Users/me/Projects/demo")
        #expect(ProjectPageHeader.meta(folder: "/hq-projects/p-1", branch: nil, bots: ["otto", "ivy"]) == "otto, ivy")
    }

    @Test func theHoldMenuIsTheOneOfAHermesChat() async throws {
        let mac = try await TalkingMac(extra: Self.words)
        defer { mac.stop() }
        let (store, client) = try await start(mac)
        defer { store.stop(); client.shutdown() }
        let services = TabRecordingServices(), provider = Holder(), host = UIViewController()
        services.account = client.account
        services.bots = [Bot(id: "otto", name: "otto", role: nil, preview: nil, lastActive: nil, isWorking: false, unread: false, pinned: false,
                             pinOrder: nil, sectionName: nil, hidden: false, canonicalSessionId: nil, head: nil)]
        provider.sessionStore = store
        let organizer = SessionsOrganizer(host: host, services: services, sessionsServices: provider)
        func titles(_ nodes: [BotMenuNode]) -> [String] {
            nodes.flatMap { node -> [String] in
                switch node.kind {
                case .tiles(let inner), .inline(let inner): titles(inner)
                default: [node.title]
                }
            }
        }
        let shown = titles(organizer.menuNodes(for: try summary(store)))
        for word in ["Pin", "Rename…", "Start Over…", "Branch in New Chat", "Add to Favorites", "New Chat in House", "Move to Project", "More", "Archive", "Delete Chat"] {
            #expect(shown.contains(word), "\(word) of \(shown)")
        }
        #expect(!shown.contains { $0.contains("Group") || $0.contains("Snooze") })
    }

    @MainActor private final class Holder: SessionsServices { var sessionStore: SessionStore? }
} }
