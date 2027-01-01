// What happens when something on the person's Mac changed while the phone was away: a chat that was deleted or started
// over, a chat made twice, marks that were not taken, a sign-in that has to be tried again.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("When your Mac changed something meanwhile", .serialized) struct Gone {
    private nonisolated static let side = "agent:otto:hq-side"

    private func client(_ mac: TalkingMac) async throws -> OpenClawGatewayClient {
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        return client
    }

    private func chat(_ client: OpenClawGatewayClient, _ id: String) -> LiveChatSession {
        LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: id, title: "otto",
                        head: nil, cache: makeTempCache(), resolveSessionId: nil)
    }

    private func open(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ id: String) async throws -> LiveChatSession {
        let chat = chat(client, id), before = mac.seen("chat.history").count
        chat.start()
        try #require(await BotsTest.waitUntil(.seconds(20)) { mac.seen("chat.history").count > before && chat.connection == .ready })
        try? await Task.sleep(for: .milliseconds(300))
        return chat
    }

    private func end(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chats: LiveChatSession...) {
        for chat in chats { chat.stopObserving(); chat.stopListening() }
        HQMacOutbox.shared.purge(accountId: client.account.id)
        client.shutdown()
        mac.stop()
    }

    private nonisolated static func page(_ params: JSONValue) -> TalkingMac.Reply {
        let key = params["sessionKey"]?.string ?? ""
        return .ok(["sessionKey": .string(key), "sessionId": .string(key == side ? "s-side" : "s-1"), "sessionInfo": ["hasActiveRun": false], "messages": []])
    }

    private nonisolated static func gone(_ reason: String) -> TalkingMac.Reply {
        .no("CHAT_GONE", reason == "deleted" ? "This chat was deleted, so your message was not sent." : "This chat was started over, so your message was not sent.",
            details: ["code": "CHAT_GONE", "reason": .string(reason)])
    }

    // MARK: Chats

    @Test func aDeletedChatIsNotBroughtBack() async throws {
        let mac = try await TalkingMac()
        mac.on("chat.history") { Self.page($0) }
        let client = try await client(mac)
        let chat = try await open(mac, client, Self.side)
        defer { end(mac, client, chat) }
        mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(20)) { chat.connection != .ready })
        chat.send("for this chat only")
        mac.on("chat.send") { $0["sessionKey"]?.string == Self.side ? Self.gone("deleted") : .ok(["status": "started"]) }
        mac.away(false)
        let bubble = try #require(chat.messages.last?.id)
        let words = "This chat was deleted, so your message was not sent."
        #expect(await BotsTest.waitUntil(.seconds(20)) { chat.hqLine(bubble) == .lost(words, main: true, stray: false) })
        #expect(mac.seen("chat.send").first?["expectedSessionId"]?.string == "s-side")
        #expect(chat.hqLine(bubble)?.words == "Not sent · Options" && chat.chatGone)
        #expect(chat.goneWords == "This chat is no longer on your Mac.")
        try? await Task.sleep(for: .milliseconds(600))
        #expect(mac.seen("chat.send").count == 1, "it is not tried again by itself")

        // The chat is off every list, so the message also stands in the Bot's main chat.
        let main = try await open(mac, client, TalkingMac.chat)
        defer { end(mac, client, main) }
        #expect(await BotsTest.waitUntil(.seconds(10)) { main.hqLine(bubble) == .lost(words, main: true, stray: true) })
        main.hqSendToMain(bubble)
        #expect(await BotsTest.waitUntil(.seconds(20)) { mac.seen("chat.send").count == 2 && main.hqLine(bubble) == nil })
        let sent = try #require(mac.seen("chat.send").dropFirst().first)
        #expect(sent["sessionKey"]?.string == TalkingMac.chat && sent["message"]?.string == "for this chat only" && sent["expectedSessionId"] == nil)
        #expect(main.messages.contains { $0.id == bubble } && !chat.messages.contains { $0.id == bubble })
        #expect(HQMacOutbox.stored(accountId: client.account.id).isEmpty)
    }

    @Test func aMessageForADeletedChatCanBeRemoved() async throws {
        let mac = try await TalkingMac()
        mac.on("chat.history") { Self.page($0) }
        mac.on("chat.send") { _ in Self.gone("deleted") }
        let client = try await client(mac)
        let chat = try await open(mac, client, Self.side), main = try await open(mac, client, TalkingMac.chat)
        defer { end(mac, client, chat, main) }
        chat.send("never mind")
        let bubble = try #require(chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(20)) { main.messages.contains { $0.id == bubble } }, "the open main chat shows it at once")
        main.hqRemove(bubble)
        #expect(!main.messages.contains { $0.id == bubble } && !chat.messages.contains { $0.id == bubble })
        #expect(HQMacOutbox.stored(accountId: client.account.id).isEmpty)
    }

    @Test func aChatThatWasStartedOverTakesNoOldMessage() async throws {
        let mac = try await TalkingMac()
        mac.on("chat.send") { $0["expectedSessionId"]?.string == "s-1" ? Self.gone("startedOver") : .ok(["status": "started"]) }
        let client = try await client(mac)
        let chat = try await open(mac, client, TalkingMac.chat)
        defer { end(mac, client, chat) }
        chat.send("about what we said")
        let bubble = try #require(chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(20)) {
            chat.hqLine(bubble) == .lost("This chat was started over, so your message was not sent.", main: true, stray: false)
        })
        #expect(!chat.chatGone, "the chat itself is still there")
        chat.hqSendToMain(bubble)
        #expect(await BotsTest.waitUntil(.seconds(20)) { mac.seen("chat.send").count == 2 && chat.hqLine(bubble) == nil })
        #expect(try #require(mac.seen("chat.send").dropFirst().first)["expectedSessionId"] == nil)
        #expect(chat.messages.contains { $0.id == bubble })
    }

    @Test func aDeletedBotOffersNoMainChat() async throws {
        let mac = try await TalkingMac()
        mac.on("chat.send") { _ in Self.gone("deleted") }
        let client = try await client(mac)
        let chat = try await open(mac, client, TalkingMac.chat)
        defer { end(mac, client, chat) }
        chat.send("hello")
        let bubble = try #require(chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(20)) {
            chat.hqLine(bubble) == .lost("This chat was deleted, so your message was not sent.", main: false, stray: false)
        })
    }

    @Test func aChatThatChangesJustNowIsAskedAgainAFewTimes() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("chat.send") { _ in .no("CONFLICT", "Restore this chat before sending a message.") }
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("hq-outbox-\(UUID().uuidString)")
        let box = HQMacOutbox(base: base, retryDelay: .milliseconds(100)), client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        box.connect(client)
        box.add(HQMacSend(id: "hqm-1", chat: Self.side, place: "p", profile: "otto", text: "a", shown: "a", written: Date()), account: client.account.id)
        #expect(await BotsTest.waitUntil(.seconds(20)) {
            box.find("hqm-1", client.account.id).map(box.state) == .refused("Restore this chat before sending a message.")
        })
        #expect(mac.seen("chat.send").count == 4)
    }

    /// The app was closed and the Mac has not answered yet: the kept list still says which conversation it was.
    @Test func theKeptListKnowsTheConversation() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        let row = try #require(SidebarSessionRow(json: ["id": .string(Self.side), "profile": "otto", "oc_version": ["sessionId": "s-kept"]]))
        client.hqSeed([row])
        #expect(client.hqSession(Self.side) == "s-kept")
        let ordinary = mac.client(hq: false)
        defer { ordinary.shutdown() }
        ordinary.hqSeed([row])
        #expect(ordinary.hqSession(Self.side) == nil)
    }

    @Test func aLostAnswerNeverMakesASecondChat() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let tries = Locked(0)
        mac.on("sessions.create") { params in
            tries.mutate { $0 += 1 }
            return tries.value == 1 ? .lost : .ok(["key": params["key"] ?? "", "sessionId": "s-new"])
        }
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("hq-outbox-\(UUID().uuidString)")
        let box = HQMacOutbox(base: base, retryDelay: .milliseconds(100)), client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        box.connect(client)
        let place = UUID().uuidString
        box.add(HQMacSend(id: "hqm-1", place: place, profile: "otto", text: "first", shown: "first", written: Date()), account: client.account.id)
        #expect(await BotsTest.waitUntil(.seconds(30)) { box.count(client.account.id) == 0 })
        let made = mac.seen("sessions.create")
        #expect(made.count == 2 && Set(made.compactMap { $0["key"]?.string }) == ["agent:otto:hq-" + place.lowercased()])
        #expect(Set(made.compactMap { $0["idempotencyKey"]?.string }) == [place])
        #expect(mac.seen("chat.send").map { $0["expectedSessionId"]?.string } == ["s-new"])
    }

    // MARK: Read and unread

    private nonisolated static func row(_ key: String, unread: Bool, mark: JSONValue = .null) -> JSONValue {
        ["key": .string(key), "sessionId": .string("s-" + key), "agentId": "otto", "displayName": "Plans", "updatedAt": 1_790_000_000_000,
         "unread": .bool(unread), "markedUnreadAt": mark]
    }

    private func store(_ mac: TalkingMac, _ rows: Locked<[JSONValue]>) async throws -> (SessionStore, OpenClawGatewayClient) {
        mac.on("sessions.list") { _ in .ok(["sessions": .array(rows.value)]) }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast, autoStart: false)
        store.start()
        await store.refresh()
        try #require(store.row(for: Self.side) != nil)
        return (store, client)
    }

    private func summary(_ store: SessionStore) throws -> SessionSummary { try #require(store.sessions.first { $0.id == Self.side }) }
    private func failed(_ store: SessionStore) -> Bool { if case .failed = store.loadState { true } else { false } }

    @Test func aReadNamesTheMarkItSawAndAnOrdinaryOpenSendsNothing() async throws {
        let mac = try await TalkingMac(features: ["session.look"])
        defer { mac.stop() }
        mac.on("sessions.patch") { .ok(["ok": true, "key": $0["key"] ?? ""]) }
        let rows = Locked([Self.row(Self.side, unread: false)])
        let (store, client) = try await store(mac, rows)
        defer { store.stop(); client.shutdown() }
        store.markOpened(try summary(store))
        store.readOpened(id: Self.side, profile: "otto")
        try? await Task.sleep(for: .milliseconds(500))
        #expect(mac.seen("sessions.patch").isEmpty, "nothing was marked, so there is nothing to say")

        store.setUnread(try summary(store), true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { mac.seen("sessions.patch").last?["unread"]?.bool == true })
        rows.set([Self.row(Self.side, unread: true, mark: 1_790_000_001_000)])
        await store.refresh()
        store.markOpened(try summary(store))
        #expect(await BotsTest.waitUntil(.seconds(10)) { mac.seen("sessions.patch").count == 2 })
        let read = mac.seen("sessions.patch")[1]
        #expect(read["unread"]?.bool == false && read["expectedMarkedUnreadAt"]?.double == 1_790_000_001_000)
        #expect(!failed(store))
    }

    @Test(arguments: ["CONFLICT", "INVALID_REQUEST"])
    func aRefusedMarkNeverFailsTheList(_ code: String) async throws {
        let mac = try await TalkingMac(features: ["session.look"])
        defer { mac.stop() }
        mac.on("sessions.patch") { _ in .no(code, "No.") }
        let rows = Locked([Self.row(Self.side, unread: true, mark: 5)])
        let (store, client) = try await store(mac, rows)
        defer { store.stop(); client.shutdown() }
        #expect(try summary(store).unread)
        let state = store.loadState
        store.markOpened(try summary(store))
        #expect(await BotsTest.waitUntil(.seconds(10)) { !mac.seen("sessions.patch").isEmpty && store.row(for: Self.side)?.unread == true })
        #expect(store.loadState == state && !failed(store))
        #expect(store.row(for: Self.side)?.unread == true, "the newer mark stays")

        rows.set([Self.row(Self.side, unread: false)])
        await store.refresh()
        store.setUnread(try summary(store), true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { mac.seen("sessions.patch").count == 2 && store.row(for: Self.side)?.unread != true })
        #expect(!failed(store) && store.row(for: Self.side)?.unread != true)
        #expect(store.device.unread.markers["otto"]?.contains(Self.side) != true)
    }

    @Test func aMacThatOnlyShowsIsAskedForNothing() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let rows = Locked([Self.row(Self.side, unread: true, mark: 5)])
        let (store, client) = try await store(mac, rows)
        defer { store.stop(); client.shutdown() }
        mac.event("hq.phone.info", ["macId": .string(TalkingMac.macId), "macName": "Studio Mac", "routes": [], "readOnly": true])
        #expect(await BotsTest.waitUntil(.seconds(10)) { client.desk.macReadOnly })
        store.markOpened(try summary(store))
        store.readOpened(id: Self.side, profile: "otto")
        try? await Task.sleep(for: .milliseconds(500))
        #expect(mac.seen("sessions.patch").isEmpty && !failed(store))
    }

    // MARK: Words

    private nonisolated static let email = "To: wren@example.com\nSubject: Friday\n\nLunch at noon?"

    /// For people to look at (TEST_RUNNER_HQ_PICTURES names the folder).
    private func picture(_ window: UIWindow, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }

    @Test func theMessageBoxSaysThatAMessageWaits() async throws {
        let mac = try await TalkingMac()
        let client = try await client(mac)
        let chat = try await open(mac, client, TalkingMac.chat)
        defer { end(mac, client, chat) }
        let screen = ChatViewController(session: chat)
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UINavigationController(rootViewController: screen)
        window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        mac.event("exec.approval.requested", TalkingMac.request("ask-1", ["title": "Send an email", "always": true, "cwd": "", "notes": [],
                                                                         "description": .string(Self.email), "command": .string(Self.email)]))
        #expect(await BotsTest.waitUntil(.seconds(10)) { !window.descendants(HQMacApprovalCard.self).isEmpty })
        try? await Task.sleep(for: .milliseconds(700))
        picture(window, "email")
        // With the keyboard down there is room to spare, and the card takes none of it.
        for button in try #require(window.descendants(HQMacApprovalCard.self).first).descendants(UIButton.self) {
            #expect(button.bounds.height < 60, "\(button.bounds.height)")
        }
        mac.event("exec.approval.resolved", ["id": "ask-1", "decision": "deny"])
        mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(30)) { screen.composer.placeholder == "Sends when your Mac is back" }, "\(screen.composer.placeholder)")
        #expect(screen.composer.allowsDeferredSend)
        try? await Task.sleep(for: .milliseconds(700))
        picture(window, "away")
    }

    /// An email from a connected app has no command of its own, so the Mac repeats its text there.
    @Test func aRequestShowsNothingTwiceAndHidesNothing() throws {
        let email = Self.email
        func texts(_ changes: [String: JSONValue]) throws -> [String] {
            let card = HQMacApprovalCard()
            card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request("ask-1", changes), epoch: 1)), bot: "otto"))
            return card.descendants(UILabel.self).filter { label in
                var view: UIView? = label
                while let at = view, at !== card { if at.isHidden { return false }; view = at.superview }
                return true
            }.compactMap(\.text)
        }
        let once = try texts(["title": "Send an email", "description": .string(email), "command": .string(email)])
        #expect(once.filter { $0.contains("wren@example.com") } == [email])
        // Anything that differs, also by one sign or as a part of the other, is shown.
        let more = try texts(["title": "Send an email", "description": .string(email), "command": .string(email + "\nBcc: juno@example.com")])
        #expect(more.contains(email) && more.contains(email + "\nBcc: juno@example.com"))
        let part = try texts(["title": "Run a command", "description": "Runs ls in a folder.", "command": "ls"])
        #expect(part.contains("ls") && part.contains("Runs ls in a folder."))
    }
} }
