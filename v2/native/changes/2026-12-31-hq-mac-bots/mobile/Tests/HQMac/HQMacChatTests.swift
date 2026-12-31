// Chats with a Bot on the person's Mac: Send always sends, messages keep the Mac's order, and one that did not get
// through is kept and never doubled.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Chats with a Bot on your Mac", .serialized) struct Chats {
    private final class Open {
        let mac: TalkingMac, client: OpenClawGatewayClient, chat: LiveChatSession
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chat: LiveChatSession) { (self.mac, self.client, self.chat) = (mac, client, chat) }
        @MainActor func close() {
            chat.stopObserving()
            chat.stopListening()
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            mac.stop()
        }
        @MainActor var words: [String] { chat.messages.map { ($0.role == .user ? "> " : "< ") + $0.plainText.trimmingCharacters(in: .whitespacesAndNewlines) } }
    }

    private func open(_ history: JSONValue = TalkingMac.history([])) async throws -> Open {
        let mac = try await TalkingMac()
        mac.on("chat.history") { _ in .ok(history) }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let chat = chat(client)
        chat.start()
        try #require(await BotsTest.waitUntil(.seconds(20)) { !mac.seen("chat.history").isEmpty && chat.connection == .ready })
        try? await Task.sleep(for: .milliseconds(300))
        return Open(mac, client, chat)
    }

    private func chat(_ client: OpenClawGatewayClient) -> LiveChatSession {
        LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                        head: nil, cache: makeTempCache(), resolveSessionId: nil)
    }

    private nonisolated static func user(_ text: String, _ send: String? = nil, waiting: Bool = false, seq: Double = 1) -> JSONValue {
        var marks: [String: JSONValue] = ["id": .string("m-\(Int(seq))"), "seq": .number(seq)]
        if let send { marks["sent"] = waiting ? ["id": .string(send), "waiting": true] : ["id": .string(send)] }
        return ["role": "user", "content": [["type": "text", "text": .string(text)]], "timestamp": .number(1_790_000_000_000 + seq * 1000),
                "__openclaw": .object(marks)]
    }
    private nonisolated static func bot(_ text: String, seq: Double) -> JSONValue {
        ["role": "assistant", "content": [["type": "text", "text": .string(text)]], "timestamp": .number(1_790_000_000_000 + seq * 1000),
         "__openclaw": ["id": .string("m-\(Int(seq))"), "seq": .number(seq)]]
    }
    private func delta(_ mac: TalkingMac, _ run: String, _ whole: String, _ chunk: String, seq: Double) {
        mac.event("chat", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "seq": .number(seq), "state": "delta",
                           "deltaText": .string(chunk), "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]])
    }
    private func final(_ mac: TalkingMac, _ run: String, _ text: String) {
        mac.event("chat", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "seq": 9, "state": "final",
                           "message": ["role": "assistant", "content": [["type": "text", "text": .string(text)]]]])
    }
    /// A page can bring text the open chat did not take over. The next piece brings all of it.
    @Test func nothingIsLostBetweenAPageAndTheNextPiece() throws {
        let session = TalkingMac.chat
        func piece(_ whole: String, _ chunk: String, _ seq: Double) -> JSONValue {
            ["runId": "r", "state": "delta", "seq": .number(seq), "deltaText": .string(chunk),
             "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]]
        }
        let page: JSONValue = ["runId": "r", "hasActiveRun": true, "text": "one two"]
        var runs = OpenClawChatRuns()
        runs.catchesUp = true
        _ = runs.receive(piece("one", "one", 1), session: session)
        _ = runs.restore(page, session: session)
        let next = runs.receive(piece("one two three", " three", 2), session: session)
        #expect(next.last?.payload["text"]?.string == "one two three")
        #expect(next.last?.payload["openclaw_replace"]?.bool == true)
        #expect(runs.receive(piece("one two three four", " four", 3), session: session).last?.payload["text"]?.string == " four")
        _ = runs.restore(["runId": "r", "hasActiveRun": true, "text": "one two three four five"], session: session)
        #expect(runs.divide(session: session) == "one two three four five", "what stands above is complete too")
        #expect(runs.receive(piece("one two three four five six", " six", 4), session: session).last?.payload["text"]?.string == " six")
    }

    private func heard(_ mac: TalkingMac, _ message: JSONValue) {
        mac.event("agent", ["stream": "user", "sessionKey": .string(TalkingMac.chat), "data": ["message": message]])
    }
    private func taken(_ mac: TalkingMac, _ runs: [String], start: Bool = false) {
        mac.event("agent", ["stream": "steer", "runId": "run-1", "sessionKey": .string(TalkingMac.chat),
                            "data": ["runs": .array(runs.map { .string($0) }), "start": .bool(start)]])
    }
    private func ids(_ mac: TalkingMac) -> [String] { mac.seen("chat.send").compactMap { $0["idempotencyKey"]?.string } }

    // MARK: Sending

    @Test func sendAlwaysSendsAtOnce() async throws {
        let o = try await open()
        defer { o.close() }
        o.chat.send("first")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 1 })
        delta(o.mac, ids(o.mac)[0], "Working", "Working", seq: 1)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> first", "< Working"] }, "\(o.words)")
        o.chat.send("second")
        o.chat.send("third")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 3 })
        #expect(o.mac.seen("chat.send").map { $0["message"]?.string } == ["first", "second", "third"])
        #expect(Set(ids(o.mac)).count == 3 && o.mac.seen("chat.send").allSatisfy { $0["queueMode"] == nil })
        #expect(o.chat.queuedMessages.isEmpty, "nothing waits in the app")
        // What the reply goes on to say stands above the messages it has not taken up.
        delta(o.mac, ids(o.mac)[0], "Working on it", " on it", seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> first", "< Working on it", "> second", "> third"] }, "\(o.words)")
        #expect(o.mac.seen("chat.abort").isEmpty)
    }

    @Test func aReplyThatTakesAMessageUpGoesOnBelowIt() async throws {
        let o = try await open()
        defer { o.close() }
        o.chat.send("first")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 1 })
        let run = ids(o.mac)[0]
        delta(o.mac, run, "One.", "One.", seq: 1)
        o.chat.send("second")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 2 && o.words.count == 3 })
        taken(o.mac, [ids(o.mac)[1]])
        delta(o.mac, run, "One.\n\nTwo.", "Two.", seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> first", "< One.", "> second", "< Two."] }, "\(o.words)")
    }

    @Test func aMessageFromTheMacOrAnotherPhoneShowsOnce() async throws {
        let o = try await open()
        defer { o.close() }
        heard(o.mac, Self.user("from the Mac", "mac-1"))
        heard(o.mac, Self.user("from the Mac", "mac-1"))
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> from the Mac"] })
        #expect(o.chat.turn.busy, "its reply is on the way")
        o.mac.on("chat.history") { _ in .ok(TalkingMac.history([Self.user("from the Mac", "mac-1"), Self.bot("Hello.", seq: 2)])) }
        final(o.mac, "mac-1", "Hello.")
        _ = await BotsTest.waitUntil(.seconds(5)) { o.words.contains("< Hello.") }
        #expect(o.words == ["> from the Mac", "< Hello."])
    }

    @Test func aChatOpenedWhileTheBotWorksHasTheMacsOrder() async throws {
        let o = try await open(TalkingMac.history([Self.user("first", "a", seq: 1), Self.user("second", "b", seq: 2),
                                                   Self.user("third", "c", waiting: true, seq: 3)],
                                                  running: "a", above: "One.", text: "One.\n\nTwo"))
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words.contains("< Two") }, "\(o.words)")
        #expect(o.words == ["> first", "> second", "< Two", "> third"] || o.words == ["> first", "< One.", "> second", "< Two", "> third"], "\(o.words)")
        #expect(o.chat.turn.busy)
    }

    @Test func theSameWordsTwiceStayTwoMessages() async throws {
        let o = try await open()
        defer { o.close() }
        o.chat.send("yes")
        o.chat.send("yes")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 2 })
        let sent = ids(o.mac)
        heard(o.mac, Self.user("yes", sent[0]))
        heard(o.mac, Self.user("yes", sent[1], waiting: true))
        taken(o.mac, [sent[1]])
        o.mac.on("chat.history") { _ in
            .ok(TalkingMac.history([Self.user("yes", sent[0], seq: 1), Self.user("yes", sent[1], seq: 2), Self.bot("Fine.", seq: 3)]))
        }
        final(o.mac, sent[0], "Fine.")
        o.chat.startRefresh(force: true)
        _ = await BotsTest.waitUntil(.seconds(10)) { o.words.last == "< Fine." && o.chat.messages.count == 3 }
        #expect(o.words == ["> yes", "> yes", "< Fine."])
    }

    @Test func anErrorIsOneSentenceWithTryAgain() async throws {
        let o = try await open()
        defer { o.close() }
        o.chat.send("first")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 1 })
        o.mac.event("chat", ["runId": .string(ids(o.mac)[0]), "sessionKey": .string(TalkingMac.chat), "seq": 1, "state": "error",
                             "errorMessage": "Your account needs you to sign in again."])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.messages.contains { $0.error == "Your account needs you to sign in again." } }, "\(o.chat.messages.map(\.error))")
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.chat.turn.busy })
    }

    // MARK: What did not get through

    @Test func aRefusedMessageKeepsItsIdOnTryAgain() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.on("chat.send") { _ in .no("INVALID_REQUEST", "This file is too large.") }
        o.chat.send("first")
        let bubble = try #require(o.chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.hqLine(bubble) == .refused("This file is too large.") })
        #expect(o.chat.hqLine(bubble)?.words == "Not sent · Try Again")
        o.mac.on("chat.send") { params in .ok(["runId": params["idempotencyKey"] ?? "", "status": "started"]) }
        o.chat.hqSendAgain(bubble)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.send").count == 2 && o.chat.hqLine(bubble) == nil })
        #expect(Set(ids(o.mac)).count == 1)
        #expect(o.words == ["> first"])
    }

    @Test func aMessageWrittenWhileTheMacIsAwayGoesWhenItIsBack() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.chat.connection != .ready })
        o.chat.send("keep this")
        o.chat.send("not this")
        let bubbles = o.chat.messages.map(\.id)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.chat.hqLine(bubbles[0]) == .away })
        #expect(o.chat.hqLine(bubbles[0])?.words == "Waiting for your Mac · Remove")
        #expect(HQMacOutbox.stored(accountId: o.client.account.id).map(\.text) == ["keep this", "not this"], "it survives a closed app")
        o.chat.hqRemove(bubbles[1])
        o.mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { !o.mac.seen("chat.send").isEmpty && o.chat.hqLine(bubbles[0]) == nil })
        try? await Task.sleep(for: .milliseconds(500))
        #expect(o.mac.seen("chat.send").map { $0["message"]?.string } == ["keep this"])
        #expect(o.words == ["> keep this"])
        #expect(HQMacOutbox.stored(accountId: o.client.account.id).isEmpty)
    }

    @Test func aLostAnswerSendsTheSameIdAgain() async throws {
        let o = try await open()
        defer { o.close() }
        let count = Locked(0)
        o.mac.on("chat.send") { params in
            count.mutate { $0 += 1 }
            return count.value == 1 ? .lost : .ok(["runId": params["idempotencyKey"] ?? "", "status": "started"])
        }
        o.chat.send("once")
        #expect(await BotsTest.waitUntil(.seconds(30)) { o.mac.seen("chat.send").count == 2 })
        #expect(Set(ids(o.mac)).count == 1)
        #expect(o.words == ["> once"])
    }

    private func outbox(_ mac: TalkingMac, _ now: Locked<Date>) async throws -> (HQMacOutbox, OpenClawGatewayClient, URL) {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("hq-outbox-\(UUID().uuidString)")
        let box = HQMacOutbox(base: base, clock: { now.value }, retryDelay: .milliseconds(100))
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        return (box, client, base)
    }

    @Test func afterAnHourThePersonIsAskedFirst() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let now = Locked(Date())
        let (box, client, _) = try await outbox(mac, now)
        defer { client.shutdown() }
        let account = client.account.id
        box.add(HQMacSend(id: HQMac.newSendId(), chat: TalkingMac.chat, place: "p", profile: "otto", text: "old", shown: "old", written: now.value), account: account)
        now.mutate { $0 += 3601 }
        box.connect(client)
        box.pump(account)
        try? await Task.sleep(for: .milliseconds(600))
        let send = try #require(box.sends(account, chat: TalkingMac.chat, place: "p").first)
        #expect(mac.seen("chat.send").isEmpty && box.state(send) == .old)
        box.again(send.id, account: account)
        #expect(await BotsTest.waitUntil(.seconds(10)) { mac.seen("chat.send").first?["idempotencyKey"]?.string == send.id && box.count(account) == 0 })
    }

    @Test func aBusyMacIsTriedAgainWithTheSameId() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let count = Locked(0)
        mac.on("chat.send") { params in
            count.mutate { $0 += 1 }
            return count.value == 1 ? .no("RATE_LIMITED", "Wait a moment.", wait: 1000) : .ok(["runId": params["idempotencyKey"] ?? "", "status": "queued"])
        }
        let (box, client, _) = try await outbox(mac, Locked(Date()))
        defer { client.shutdown() }
        box.connect(client)
        box.add(HQMacSend(id: "hqm-1", chat: TalkingMac.chat, place: "p", profile: "otto", text: "a", shown: "a", written: Date()), account: client.account.id)
        #expect(await BotsTest.waitUntil(.seconds(15)) { box.count(client.account.id) == 0 })
        #expect(mac.seen("chat.send").map { $0["idempotencyKey"]?.string } == ["hqm-1", "hqm-1"])
    }

    @Test func signingOutTakesTheMessagesWithIt() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("hq-outbox-\(UUID().uuidString)")
        let box = HQMacOutbox(base: base)
        box.add(HQMacSend(id: "hqm-1", chat: "c", place: "p", profile: "otto", text: "a", shown: "a", written: Date()), account: "demo")
        #expect(HQMacOutbox.stored(accountId: "demo", base: base).count == 1)
        box.purge(accountId: "demo")
        #expect(HQMacOutbox.stored(accountId: "demo", base: base).isEmpty)
    }

    // MARK: The screen

    private func descendants<T: UIView>(_ view: UIView, _ type: T.Type) -> [T] {
        view.subviews.flatMap { ($0 as? T).map { [$0] } ?? descendants($0, type) }
    }

    /// `name` keeps a picture for people to look at (TEST_RUNNER_HQ_PICTURES names the folder).
    private func picture(_ window: UIWindow, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }

    @Test(arguments: [UIUserInterfaceStyle.light, .dark])
    func theOpenChatShowsTheRequestAndSaysWhenItWasAlreadyAllowed(look: UIUserInterfaceStyle) async throws {
        let o = try await open(TalkingMac.history([Self.user("Build it again from scratch.", "a", seq: 1)], running: "a", text: "First I clean up."))
        defer { o.close() }
        o.mac.on("approval.resolve") { _ in
            .no("ALREADY_ANSWERED", "Already allowed.", details: ["code": "ALREADY_ANSWERED", "decision": "allow-once", "reason": "answered",
                                                                 "by": ["kind": "mac", "name": "Studio Mac"], "at": 1])
        }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = look
        window.rootViewController = UINavigationController(rootViewController: ChatViewController(session: o.chat))
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        o.mac.event("exec.approval.requested", TalkingMac.request())
        let card = { self.descendants(window, HQMacApprovalCard.self).first }
        #expect(await BotsTest.waitUntil(.seconds(15)) {
            card()?.readToTheEnd()
            return card()?.canTap(.answer(.deny)) == true
        })
        try? await Task.sleep(for: .milliseconds(600))
        picture(window, "ask-\(look == .dark ? "dark" : "light")")
        let shown = try #require(card())
        #expect(shown.window != nil && shown.bounds.height > 100)
        let no = try #require(descendants(shown, UIButton.self).first { $0.configuration?.title == "Don’t Allow" })
        no.sendActions(for: .primaryActionTriggered)
        no.sendActions(for: .touchUpInside)
        #expect(await BotsTest.waitUntil(.seconds(15)) { card().map { self.descendants($0, UIButton.self).contains { $0.configuration?.title == "Stop" } } == true })
        #expect(descendants(card()!, UILabel.self).contains { $0.text?.contains("Already allowed on Studio Mac.") == true })
        #expect(o.mac.seen("approval.resolve").count == 1 && o.mac.seen("approval.resolve")[0]["decision"] == "deny")
        try? await Task.sleep(for: .milliseconds(400))
        picture(window, "already-\(look == .dark ? "dark" : "light")")
        let stop = try #require(descendants(card()!, UIButton.self).first { $0.configuration?.title == "Stop" })
        #expect(await BotsTest.waitUntil(.seconds(5)) { card()?.canTap(.stop) == true })
        stop.sendActions(for: .touchUpInside)
        stop.sendActions(for: .primaryActionTriggered)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.mac.seen("chat.abort").isEmpty })
        #expect(card() == nil)
    }

    // MARK: Bots to look at, and what stays on the Mac

    @Test func aBotForReadingSaysToUseItOnTheMac() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("agents.list") { _ in .ok(["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "phone": "read"], ["id": "wren", "name": "wren"]]]) }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        _ = try? await client.get("/api/profiles")
        #expect(await BotsTest.waitUntil(.seconds(10)) { client.desk.isReadOnly("otto") })
        #expect(!client.desk.isReadOnly("wren"))
        let screen = ChatViewController(session: chat(client))
        screen.loadViewIfNeeded()
        #expect(HQMacChatScreen(screen)?.viewOnlyReason == "Use this Bot on your Mac")
    }

    /// The Mac refuses a new name, another model, starting over and deleting there, so nothing here offers them.
    @Test func aChatOfABotForReadingOffersOnlyWhatTheMacTakes() async throws {
        @MainActor final class Provider: SessionsServices { var sessionStore: SessionStore? }
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let reads = Locked(true)
        mac.on("agents.list") { _ in
            .ok(["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "phone": .string(reads.value ? "read" : "full")]]])
        }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        _ = try? await client.get("/api/profiles")
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.desk.isReadOnly("otto") })

        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
        defer { store.stop() }
        let services = TabRecordingServices(), provider = Provider(), host = UIViewController()
        services.account = client.account
        provider.sessionStore = store
        let organizer = SessionsOrganizer(host: host, services: services, sessionsServices: provider)
        let side = SessionSummary(id: "agent:otto:hq-side", profile: "otto", title: "Garden plan", unread: false, isRunning: false)
        func offered() -> Set<String> {
            func titles(_ nodes: [BotMenuNode]) -> [String] {
                nodes.flatMap { node in
                    switch node.kind {
                    case .tiles(let inner), .inline(let inner): titles(inner)
                    default: [node.title]
                    }
                }
            }
            return Set(titles(organizer.menuNodes(for: side)) + organizer.trailingActions(for: side, key: "x").actions.compactMap(\.title))
        }
        func rows(_ screen: ChatViewController) -> Set<String> {
            func ids(_ all: [UIMenuElement]) -> [String] { all.flatMap { ($0 as? UIMenu).map { ids($0.children) } ?? [$0.title] } }
            return Set(ids(screen.menus?.moreMenuElements() ?? []))
        }
        let screen = ChatViewController(session: chat(client))
        screen.menus = ChatMenus.install(on: screen, account: client.account, info: {})
        screen.loadViewIfNeeded()

        let changes: Set = ["Rename…", "Start Over…", "Delete Chat", "Delete"]
        #expect(offered().isDisjoint(with: changes), "\(offered())")
        #expect(offered().isSuperset(of: ["Pin", "Mark Unread", "Archive"]), "\(offered())")
        #expect(rows(screen).isDisjoint(with: changes) && !rows(screen).isEmpty, "\(rows(screen))")

        reads.set(false)
        _ = try? await client.get("/api/profiles")
        try #require(await BotsTest.waitUntil(.seconds(10)) { !client.desk.isReadOnly("otto") })
        #expect(offered().isSuperset(of: changes), "\(offered())")
        #expect(rows(screen).contains("Rename…"), "\(rows(screen))")
    }

    @Test func schedulesArePausedAndRunHereButWrittenOnTheMac() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("cron.list") { _ in
            .ok(["jobs": [["id": "job-1", "agentId": "otto", "name": "Morning notes", "enabled": true, "createdAtMs": 1, "updatedAtMs": 1,
                           "schedule": ["kind": "cron", "expr": "0 8 * * *"], "payload": ["kind": "agentTurn", "message": "Write the notes."], "state": [:]]], "total": 1])
        }
        mac.on("cron.update") { _ in .ok(["id": "job-1", "enabled": false]) }
        mac.on("cron.run") { _ in .ok(["ok": true, "enqueued": true, "runId": "run-9"]) }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let store = JobsStore(client: client, account: client.account, directory: nil)
        #expect(store.editsLocked && store.editsOnMac && !store.readOnlyGateway)
        await store.refresh()
        let job = try #require(store.jobs.first { $0.id == "job-1" })
        _ = await store.setPaused(job, true)
        let change = try #require(mac.seen("cron.update").first)
        #expect(change["patch"]?["enabled"]?.bool == false && change["patch"]?.object?.count == 1, "nothing but the pause")
        _ = await store.runNow(job)
        #expect(mac.seen("cron.run").count == 1)
    }

    @Test func otherAccountsHaveNoneOfThis() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("agents.list") { _ in .ok(["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "phone": "read"]]]) }
        let client = mac.client(hq: false)
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        _ = try? await client.get("/api/profiles")
        try? await Task.sleep(for: .milliseconds(300))
        #expect(!client.desk.isReadOnly("otto"))
        let screen = ChatViewController(session: chat(client))
        #expect(HQMacChatScreen(screen) == nil)
    }
} }
