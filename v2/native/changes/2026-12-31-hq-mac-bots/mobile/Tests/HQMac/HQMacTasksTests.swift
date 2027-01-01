// Tasks with a Mac that runs HQ's own Bots: the usual list, over that Mac's own calls. An older Mac has none of it.

import Foundation
import UIKit
import Testing
@testable import HermesHQNative

/// A Mac that keeps tasks, as `notes-h-tasks` says it answers.
nonisolated final class TaskMac: Sendable {
    static let calls = ["tasks.list", "tasks.create", "tasks.update", "tasks.delete", "tasks.settings.get", "tasks.settings.set",
                        "tasks.sections.set", "tasks.attach", "tasks.detach", "tasks.file.read", "sessions.create"]
    let mac: TalkingMac
    let tasks = Locked<[JSONValue]>([])
    let rev = Locked(1)
    let settings = Locked<JSONValue>(["enabled": true, "capture": "ask", "sort": "smart", "group": "smart", "goals": false, "ideas": false])

    static func task(_ id: String, _ title: String, rev: Int = 1, _ more: [String: JSONValue] = [:]) -> JSONValue {
        let base: [String: JSONValue] = ["id": .string(id), "rev": .number(Double(rev)), "title": .string(title), "notes": "", "who": "me", "status": "open",
                                         "steps": [], "made": [], "log": [], "position": .number(Double(id.count)), "created_by": "you"]
        return .object(base.merging(more) { $1 })
    }

    init(_ rows: [JSONValue] = [], extra: [String] = []) async throws {
        mac = try await TalkingMac(extra: Self.calls + extra)
        tasks.set(rows)
        mac.on("tasks.list") { [tasks, rev, settings] params in
            if params["since"]?.int == rev.value { return .ok(["rev": .number(Double(rev.value)), "unchanged": true]) }
            return .ok(["rev": .number(Double(rev.value)), "tasks": .array(tasks.value), "settings": settings.value,
                        "sections": [["id": "s-1", "name": "Home"]], "fields": true, "files": true, "lists": true, "custom_repeat": true,
                        "repeats": ["daily", "weekly"], "pages": false])
        }
        mac.on("tasks.create") { [tasks, rev] params in
            var made = params["fields"]?.object ?? [:]
            made["id"] = .string("n-\(tasks.value.count + 1)")
            made["rev"] = 1
            tasks.mutate { $0.append(.object(made)) }
            rev.mutate { $0 += 1 }
            return .ok(["task": .object(made), "rev": .number(Double(rev.value))])
        }
        mac.on("tasks.update") { [tasks, rev] params in
            guard let at = tasks.value.firstIndex(where: { $0["id"] == params["id"] }), var task = tasks.value[at].object else { return .no("NOT_FOUND", "It is gone.") }
            guard task["rev"] == params["rev"] else { return .no("CONFLICT", "Changed.", details: ["task": .object(task)]) }
            task.merge(params["fields"]?.object ?? [:]) { $1 }
            task["rev"] = .number(Double((params["rev"]?.int ?? 0) + 1))
            let next = JSONValue.object(task)
            tasks.mutate { $0[at] = next }
            rev.mutate { $0 += 1 }
            return .ok(["task": next, "rev": .number(Double(rev.value))])
        }
        mac.on("tasks.delete") { [tasks, rev] params in
            tasks.mutate { $0.removeAll { $0["id"] == params["id"] } }
            rev.mutate { $0 += 1 }
            return .ok(["ok": true, "rev": .number(Double(rev.value))])
        }
        mac.on("tasks.settings.get") { [settings] _ in .ok(settings.value) }
        mac.on("tasks.settings.set") { [settings] params in
            settings.mutate { $0 = .object(($0.object ?? [:]).merging(params["fields"]?.object ?? [:]) { $1 }) }
            return .ok(settings.value)
        }
    }

    @MainActor func ready() async throws -> OpenClawGatewayClient {
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        return client
    }
}

@MainActor final class WorkPages: PagesServices {
    private let client: OpenClawGatewayClient
    var bots: [Bot]
    init(_ client: OpenClawGatewayClient, bots: [Bot] = []) { self.client = client; self.bots = bots }
    static func bot(_ id: String) -> Bot {
        Bot(id: id, name: id, role: nil, preview: nil, lastActive: nil, isWorking: false, unread: false, pinned: false, pinOrder: nil,
            sectionName: nil, hidden: false, canonicalSessionId: nil, head: nil)
    }
    var account: GatewayAccount? { client.account }
    var gateway: (any GatewayClient)? { client }
    var readOnlyGateway: Bool { false }
    func chat(for session: SessionSummary) -> ChatSessionModel { UnavailableChat(title: session.title, profile: session.profile, head: nil) }
    var onSignOutPages: (() -> Void)?
}

extension HQMacTests { @MainActor @Suite("Tasks on your Mac", .serialized) struct Tasks {
    private func store(_ client: OpenClawGatewayClient) -> TasksStore {
        TasksStore(api: TasksAPI(client: client), account: client.account, directory: nil)
    }

    @Test func theListIsReadChangedAndEmptied() async throws {
        let host = try await TaskMac([TaskMac.task("t-1", "Water the plants")])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = store(client)
        await store.refresh()
        #expect(store.tasks.map(\.title) == ["Water the plants"] && !store.needsAddOn && store.error == nil)
        #expect(store.fieldsSupported && store.filesSupported && store.listsSupported && store.customRepeatSupported)
        #expect(!store.goalsSupported && !store.pagesSupported && store.sections.map(\.name) == ["Home"])

        let fields = TodoWire.newTask(title: "Pack", who: .together, bot: "otto", due: "2026-11-20", repeatRule: "weekly", prep: true)
        let made = try #require(await store.add(fields))
        #expect(made.id == "n-2" && made.bot == "otto" && made.due == "2026-11-20" && made.repeatRule == "weekly")
        let sent = try #require(host.mac.seen("tasks.create").first)
        let named = Set((sent["fields"]?.object ?? [:]).keys)
        #expect(!named.isEmpty && named.isSubset(of: HQMacTasks.fields), "one it does not know and it refuses all: \(sent)")
        #expect(sent["idempotencyKey"]?.nonEmptyString != nil)

        #expect(await store.setDone("t-1", true))
        let update = try #require(host.mac.seen("tasks.update").first)
        #expect(update["id"] == "t-1" && update["rev"] == 1 && update["fields"]?["status"] == "done")
        #expect(await store.delete("n-2"))
        #expect(host.tasks.value.count == 1 && store.tasks.map(\.id) == ["t-1"])
    }

    @Test func noTaskGoesToABotCalledDefault() {
        #expect(HQMacTasks.kept(["title": "Pack", "bot": "default", "prep": true, "goal": "g"]) == ["title": "Pack"])
        #expect(HQMacTasks.kept(["bot": "wren"]) == ["bot": "wren"])
        #expect(HQMacTasks.kept(["bot": .null]) == ["bot": .null], "taking its Bot away is a change")
    }

    @Test func aTaskWhoseAnswerWasLostIsNotMadeTwice() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = store(client)
        await store.refresh()
        host.mac.on("tasks.create") { _ in .lost }
        let shown = try #require(await store.add(["title": "Pack", "who": "me"]))
        #expect(store.pendingCount == 1 && store.task(shown.id) != nil, "it waits for the Mac")
        host.mac.on("tasks.create") { params in .ok(["task": TaskMac.task("n-1", params["fields"]?["title"]?.string ?? ""), "rev": 2]) }
        host.tasks.set([TaskMac.task("n-1", "Pack")])
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        await store.flushPending()
        let keys = host.mac.seen("tasks.create").map { $0["idempotencyKey"] }
        #expect(keys.count >= 2 && Set(keys).count == 1 && keys[0]?.nonEmptyString != nil, "\(keys)")
        #expect(store.pendingCount == 0 && store.tasks.map(\.id) == ["n-1"])
    }

    @Test func aChangeOverAnotherOneKeepsBoth() async throws {
        let host = try await TaskMac([TaskMac.task("t-1", "Pack")])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = store(client)
        await store.refresh()
        host.tasks.set([TaskMac.task("t-1", "Pack", rev: 5, ["notes": "Shoes too"])])
        #expect(await store.patch("t-1", ["due": "2026-11-21"]))
        #expect(store.task("t-1")?.due == "2026-11-21" && store.task("t-1")?.notes == "Shoes too")
        #expect(host.mac.seen("tasks.update").map { $0["rev"]?.int } == [1, 5])
    }

    @Test func aRefusalIsSaidInTheMacsWords() async throws {
        let host = try await TaskMac([TaskMac.task("t-1", "Pack")])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = store(client)
        await store.refresh()
        host.mac.on("tasks.create") { _ in .no("INVALID_REQUEST", "A task needs a title.") }
        #expect(await store.add(["title": "", "who": "me"]) == nil)
        #expect(store.addFailure?.contains("A task needs a title.") == true, "\(store.addFailure ?? "")")
        #expect(store.tasks.count == 1)
    }

    @Test func aMacThatIsAwayIsCalledAMac() async throws {
        let host = try await TaskMac([TaskMac.task("t-1", "Pack")])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        host.mac.away(true)
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.connectionState != .ready })
        do { _ = try await TasksAPI(client: client).list(since: nil); Issue.record("it is away") }
        catch {
            #expect(TasksStore.isOfflineError(error), "a change waits then: \(error)")
            #expect(PagesREST.reason(error) == HQMacWords.unreachable, "\(PagesREST.reason(error))")
        }
    }

    /// A phone that did not see a list says which ones it saw, so the Mac does not take the others for deleted.
    @Test func aListThisPhoneNeverSawIsNotDeleted() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { HQMacWork.forget(client.account.id); client.shutdown(); host.mac.stop() }
        HQMacWork.forget(client.account.id)
        let there = Locked(["s-1"])
        host.mac.on("tasks.sections.set") { params in
            if let known = params["known"]?.array?.compactMap(\.string), !Set(there.value).isSubset(of: known) { return .no("CONFLICT", "Changed.") }
            let saved = (params["sections"]?.array ?? []).enumerated().map { at, row -> JSONValue in
                ["id": .string(row["id"]?.nonEmptyString ?? "s-new\(at)"), "name": row["name"] ?? ""]
            }
            there.set(saved.compactMap { $0["id"]?.string })
            return .ok(["sections": .array(saved), "rev": 9])
        }
        _ = try await TasksAPI(client: client).saveSections([TodoUserSection(id: "s-1", name: "Home")])
        #expect(try #require(host.mac.seen("tasks.sections.set").first)["known"] == nil, "nothing was read yet")

        let store = store(client)
        await store.refresh()
        let added = await store.saveSections(store.sections + [TodoUserSection(id: TodoIDs.local(), name: "Work")])
        #expect(added?.map(\.id) == ["s-1", "s-new1"])
        #expect(host.mac.seen("tasks.sections.set").last?["known"] == ["s-1"])
        _ = try await TasksAPI(client: client).saveSections(added ?? [])
        #expect(host.mac.seen("tasks.sections.set").last?["known"] == ["s-1", "s-new1"], "its answer counts as read")

        there.mutate { $0.append("s-mac") }
        var said: [String] = []
        store.onNotice = { said.append($0) }
        let reads = host.mac.seen("tasks.list").count
        #expect(await store.saveSections([TodoUserSection(id: "s-1", name: "House")]) == nil)
        #expect(said == [HQMacTasks.listsChanged], "\(said)")
        #expect(host.mac.seen("tasks.list").count > reads && store.sections.first?.name == "Home", "read again")
        #expect(there.value.contains("s-mac"))
    }

    @Test func onlyAChangedSettingIsSent() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = store(client)
        await store.refresh()
        var next = store.settings
        next.capture = "auto"
        #expect(await store.saveSettings(next))
        #expect(host.mac.seen("tasks.settings.set").map { $0["fields"] } == [["capture": "auto"]])
        #expect(store.settings.capture == "auto" && store.settings.enabled)
        #expect(await store.saveSettings(store.settings))
        #expect(host.mac.seen("tasks.settings.set").count == 1, "nothing changed")
    }

    @Test func aFileOfATaskComesInPiecesByItsName() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        host.mac.on("tasks.file.read") { params in
            let second = params["offset"]?.int == 6
            return .ok(["id": "m-1", "name": "list.md", "mime": "text/markdown", "size": 12, "revision": "r-1", "offset": .number(second ? 6 : 0),
                        "data": .string(Data((second ? "bring." : "Coats ").utf8).base64EncodedString()), "next": second ? .null : 6])
        }
        let path = HQMacTasks.path(task: "t-1", item: TodoMade(id: "m-1", title: "List", kind: "file", ref: "a/list.md"))
        #expect(HQMacTasks.file(path)?.task == "t-1" && HQMacTasks.file(path)?.item == "m-1" && HQMacTasks.file(path)?.name == "a_list.md")
        #expect(HQMacTasks.file("/Users/me/list.md") == nil)
        let reads = try #require(HQMacReads(client, chat: nil)), file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        _ = try await reads.download("/api/fs/download", query: [URLQueryItem(name: "path", value: path)], to: file, ceiling: 1_000, priority: 0.5, progress: nil)
        #expect(try String(contentsOf: file, encoding: .utf8) == "Coats bring.")
        let asked = host.mac.seen("tasks.file.read")
        #expect(asked.count == 2 && asked[0]["id"] == "t-1" && asked[0]["item"] == "m-1" && asked[1]["revision"] == "r-1")
    }

    @Test func theListIsReadAgainWhenTheMacSaysSo() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let heard = Locked<[JSONValue]>([]), events = client.events()
        let listener = Task { for await event in events where event.type == "tasks.changed" { heard.mutate { $0.append(event.payload) } } }
        defer { listener.cancel() }
        #expect(await BotsTest.waitUntil(.seconds(10)) {
            host.mac.event("tasks.changed", ["rev": 4])
            return heard.value.contains { $0["rev"] == 4 }
        })
    }

    // MARK: The task's own chat

    @Test func aTasksFirstMessageWaitsForTheMacAndMakesOneHiddenChat() async throws {
        let host = try await TaskMac([TaskMac.task("t-1", "Pack")])
        host.mac.on("sessions.create") { _ in .ok(["key": "agent:otto:c-9", "sessionId": "s-9", "ok": true]) }
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let linked = Locked<[String]>([]), before = HQMacStart.made
        HQMacStart.made = { _, task, bot, chat in linked.mutate { $0.append("\(task) \(bot) \(chat)") } }
        defer { HQMacStart.made = before; HQMacOutbox.shared.purge(accountId: client.account.id) }

        let extra: [String: JSONValue] = ["hidden": true, "title": "Task: Pack"]
        var chat: LiveChatSession? = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: nil, title: "Pack", head: nil,
                                                     cache: makeTempCache(), resolveSessionId: { throw CancellationError() }, startsNew: true)
        chat?.hq.start = HQMacStart(extra, account: client.account)
        chat?.hqStarts(task: "t-1")
        chat?.start()
        host.mac.away(true)
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.connectionState != .ready })
        chat?.send("What do I need?")
        try #require(await BotsTest.waitUntil(.seconds(10)) { HQMacStart.waiting(extra, profile: "otto", account: client.account) != nil }, "it is kept")
        #expect(HQMacStart.waiting(["hidden": true, "title": "Task: Other"], profile: "otto", account: client.account) == nil)
        chat?.stop()
        chat = nil
        host.mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(30)) { linked.value == ["t-1 otto agent:otto:c-9"] }, "\(linked.value)")
        let made = try #require(host.mac.seen("sessions.create").first)
        #expect(made["hidden"] == true, "no list shows it: \(made)")
        #expect(Set(host.mac.seen("sessions.create").map { $0["key"] ?? $0["idempotencyKey"] }).count == 1)
        #expect(await BotsTest.waitUntil(.seconds(10)) { host.mac.seen("chat.send").contains { $0["sessionKey"] == "agent:otto:c-9" } })
    }

    // MARK: Where it is offered

    @Test func anOlderMacHasNeitherPage() async throws {
        let old = try await TalkingMac()
        let client = old.client(), other = old.client(hq: false)
        defer { client.shutdown(); other.shutdown(); old.stop() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        for work in HQMacWork.allCases { #expect(!work.on(client) && !work.on(other), "\(work)") }
        #expect(!HQMacPages.keeps(row: "tasks", for: client.account, client) && !HQMacPages.keeps(row: "pinned", for: client.account, client))
        await #expect(throws: (any Error).self) { try await TasksAPI(client: client).list(since: nil) }
        #expect(old.seen("tasks.list").isEmpty, "it is never asked")
    }

    @Test func whatAMacOffersIsKnownWhileItIsAway() async throws {
        let host = try await TaskMac()
        let client = try await host.ready()
        defer { HQMacWork.forget(client.account.id); client.shutdown(); host.mac.stop() }
        HQMacWork.forget(client.account.id)
        #expect(HQMacWork.tasks.on(client) && !HQMacWork.tiles.on(client))
        #expect(HQMacWork.note(client) && !HQMacWork.note(client), "said once")
        #expect(HQMacWork.tasks.on(nil, account: client.account) && !HQMacWork.tiles.on(nil, account: client.account))
        #expect(HQMacPages.keeps(row: "tasks", for: client.account, client) && !HQMacPages.keeps(row: "pinned", for: client.account, client))
    }

    @Test func otherAccountsKeepTheirPages() {
        let hermes = PagesFakeClient { _ in [:] }
        for work in HQMacWork.allCases { #expect(work.on(hermes)) }
        #expect(HQMacPages.keeps(row: "tasks", for: hermes.account) && HQMacPages.keeps(row: "pinned", for: hermes.account))
    }
} }
