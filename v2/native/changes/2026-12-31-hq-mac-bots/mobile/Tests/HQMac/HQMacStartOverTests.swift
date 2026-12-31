// A chat that is started over on the Mac while the phone has it open or is away, a Bot whose right changed there, and
// what the phone says while the Mac can't be reached.

import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("A chat started over on your Mac", .serialized) struct StartOver {
    private nonisolated static let side = "agent:otto:hq-side"
    private nonisolated static let words = "This chat was started over, so your message was not sent."

    /// What the Mac answers to `chat.history`, changed as a test goes on.
    private struct Page: Sendable { var session = "s-1", messages: [JSONValue] = [], running: String?, receipts: [JSONValue] = [] }

    private final class Open {
        let mac: TalkingMac, client: OpenClawGatewayClient, chat: LiveChatSession, page: Locked<Page>
        let notices = Locked<[String]>([])
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chat: LiveChatSession, _ page: Locked<Page>) {
            (self.mac, self.client, self.chat, self.page) = (mac, client, chat, page)
            chat.onNotice = { [notices] text in notices.mutate { $0.append(text) } }
        }
        @MainActor func close() {
            chat.stopObserving()
            chat.stopListening()
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            mac.stop()
        }
        @MainActor var words: [String] { chat.messages.map { ($0.role == .user ? "> " : "< ") + $0.plainText.trimmingCharacters(in: .whitespacesAndNewlines) } }
        var sent: [String] { mac.seen("chat.send").compactMap { $0["idempotencyKey"]?.string } }
    }

    private nonisolated static func row(_ role: String, _ text: String, seq: Double) -> JSONValue {
        ["role": .string(role), "content": [["type": "text", "text": .string(text)]], "timestamp": .number(1_790_000_000_000 + seq * 1000),
         "__openclaw": ["id": .string("m-\(Int(seq))"), "seq": .number(seq)]]
    }

    private func open(_ key: String = TalkingMac.chat, _ messages: [JSONValue]? = nil) async throws -> Open {
        let mac = try await TalkingMac()
        let page = Locked(Page(messages: messages ?? [Self.row("user", "old question", seq: 1), Self.row("assistant", "old answer", seq: 2)]))
        mac.on("chat.history") { params in
            let now = page.value, wanted = params["inputRunIds"]?.array ?? []
            var info: [String: JSONValue] = ["hasActiveRun": .bool(now.running != nil)]
            if let running = now.running { info["activeRunIds"] = [.string(running)] }
            var answer: [String: JSONValue] = ["sessionKey": params["sessionKey"] ?? "", "sessionId": .string(now.session),
                                               "sessionInfo": .object(info), "messages": .array(now.messages)]
            if let running = now.running { answer["inFlightRun"] = ["runId": .string(running), "text": ""] }
            answer["inputReceipts"] = .array(now.receipts.filter { row in wanted.contains { $0 == row["runId"] } })
            return .ok(.object(answer))
        }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: key, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.start()
        try #require(await BotsTest.waitUntil(.seconds(20)) { !mac.seen("chat.history").isEmpty && chat.connection == .ready })
        try? await Task.sleep(for: .milliseconds(300))
        return Open(mac, client, chat, page)
    }

    /// The Bot is in the middle of a reply, and one more message waits on the Mac.
    private func busy(_ o: Open, _ key: String = TalkingMac.chat) async throws {
        o.chat.send("first")
        try #require(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 1 })
        o.mac.event("chat", ["runId": .string(o.sent[0]), "sessionKey": .string(key), "seq": 1, "state": "delta",
                             "deltaText": "Working", "message": ["role": "assistant", "content": [["type": "text", "text": "Working"]]]])
        try #require(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> old question", "< old answer", "> first", "< Working"] }, "\(o.words)")
        o.chat.send("waits behind")
        let account = o.client.account.id
        try #require(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 2 && HQMacOutbox.shared.count(account) == 0 })
        #expect(o.words.last == "> waits behind")
    }

    private func reset(_ o: Open, _ key: String = TalkingMac.chat, notRead: [String]) {
        o.mac.event("sessions.changed", ["action": "reset", "reason": "startedOver", "sessionKey": .string(key), "agentId": "otto", "sessionId": "s-2",
                                         "previousSessionId": "s-1", "notRead": .array(notRead.map(JSONValue.string))])
    }

    // MARK: Started over

    /// `ends`: whether the end of the stopped reply arrives before the news.
    @Test(arguments: [true, false]) func duringAReplyOnlyTheNewConversationStays(_ ends: Bool) async throws {
        let o = try await open()
        defer { o.close() }
        try await busy(o)
        o.page.set(Page(session: "s-2"))
        if ends { o.mac.event("chat", ["runId": .string(o.sent[0]), "sessionKey": .string(TalkingMac.chat), "seq": 2, "state": "aborted"]) }
        reset(o, notRead: [o.sent[1]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> waits behind"] }, "\(o.words)")
        let bubble = try #require(o.chat.messages.last?.id)
        #expect(o.chat.hqLine(bubble) == .lost(Self.words, main: true, stray: false))
        #expect(o.chat.hqLine(bubble)?.words == "Not sent · Options" && !o.chat.isRunning && !o.chat.chatGone)
        // It stays that way, and the Bot's new conversation takes it when the person says so.
        try? await Task.sleep(for: .milliseconds(1500))
        #expect(o.words == ["> waits behind"] && o.sent.count == 2)
        #expect(o.chat.hqChoices(bubble) == [.here], "this is the main chat already")
        o.chat.hqSendOn(bubble, .here)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 3 && o.chat.hqLine(bubble) == nil })
        let again = try #require(o.mac.seen("chat.send").last)
        #expect(again["message"]?.string == "waits behind" && again["expectedSessionId"] == nil)
        #expect(o.words == ["> waits behind"])
        // What is written now belongs to the new conversation.
        o.chat.send("and this")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 4 })
        #expect(o.mac.seen("chat.send").last?["expectedSessionId"]?.string == "s-2")
    }

    @Test func whileThePhoneWasAwayTheMacIsAsked() async throws {
        let o = try await open()
        defer { o.close() }
        try await busy(o)
        o.chat.send("the Bot read this one")
        let account = o.client.account.id
        try #require(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 3 && HQMacOutbox.shared.count(account) == 0 })
        o.mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.chat.connection != .ready })
        o.page.set(Page(session: "s-2", messages: [Self.row("user", "new question", seq: 1), Self.row("assistant", "new answer", seq: 2)], receipts: [
            ["runId": .string(o.sent[0]), "state": "consumed", "cancelled": true, "code": "CHAT_GONE", "reason": "startedOver"],
            ["runId": .string(o.sent[1]), "state": "cancelled", "cancelled": true, "queued": false, "code": "CHAT_GONE", "reason": "startedOver"],
            ["runId": .string(o.sent[2]), "state": "consumed", "code": "CHAT_GONE", "reason": "startedOver"],
        ]))
        o.mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.words == ["> new question", "< new answer", "> waits behind"] }, "\(o.words)")
        #expect(o.chat.hqLine(try #require(o.chat.messages.last?.id)) == .lost(Self.words, main: true, stray: false))
        #expect(!o.chat.isRunning && o.sent.count == 3)
    }

    /// The chat was closed, and with `relaunch` the app too, when it was started over.
    @Test(arguments: [false, true]) func whatWaitedIsNotForgottenWithTheChatClosed(_ relaunch: Bool) async throws {
        let o = try await open()
        defer { o.close() }
        try await busy(o)
        let account = o.client.account.id
        o.chat.stopObserving()
        o.chat.stopListening()
        o.mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.client.connectionState != .ready })
        #expect(HQMacOutbox.stored(accountId: account).isEmpty, "the Mac has them all")
        if relaunch { HQMacOutbox.shared.forgetForTests(account) }
        o.page.set(Page(session: "s-2", messages: [Self.row("user", "new question", seq: 1), Self.row("assistant", "new answer", seq: 2)], receipts: [
            ["runId": .string(o.sent[0]), "state": "consumed", "code": "CHAT_GONE", "reason": "startedOver"],
            ["runId": .string(o.sent[1]), "state": "cancelled", "cancelled": true, "queued": false, "code": "CHAT_GONE", "reason": "startedOver"],
        ]))
        o.mac.away(false)
        try #require(await BotsTest.waitUntil(.seconds(20)) { o.client.connectionState == .ready })
        let chat = LiveChatSession(client: o.client, account: o.client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.start()
        defer { chat.stopObserving(); chat.stopListening() }
        #expect(await BotsTest.waitUntil(.seconds(20)) { chat.messages.map(\.plainText) == ["new question", "new answer", "waits behind"] },
                "\(chat.messages.map(\.plainText))")
        #expect(chat.hqLine(try #require(chat.messages.last?.id)) == .lost(Self.words, main: true, stray: false))
        #expect(HQMacOutbox.stored(accountId: account).map(\.text) == ["waits behind"] && o.sent.count == 2)
    }

    @Test func whatAReplyTookUpIsKeptNoLonger() async throws {
        let o = try await open()
        defer { o.close() }
        try await busy(o)
        let file = HQMacOutbox.file(accountId: o.client.account.id)
        #expect(FileManager.default.fileExists(atPath: file.path))
        o.mac.event("agent", ["stream": "steer", "sessionKey": .string(TalkingMac.chat), "data": ["runs": [.string(o.sent[1])]]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { !FileManager.default.fileExists(atPath: file.path) })
        #expect(o.words.contains("> waits behind"))
    }

    /// The new conversation counts its messages from the start again, so a new one can have an old one's number.
    @Test func aReplyInTheNewConversationGoesOn() async throws {
        let o = try await open()
        defer { o.close() }
        try await busy(o)
        o.page.set(Page(session: "s-2", messages: [Self.row("user", "written on the Mac", seq: 1)], running: "run-2"))
        reset(o, notRead: [])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> written on the Mac"] && o.chat.isRunning }, "\(o.words)")
        o.mac.event("chat", ["runId": "run-2", "sessionKey": .string(TalkingMac.chat), "seq": 1, "state": "delta",
                             "deltaText": "Hello", "message": ["role": "assistant", "content": [["type": "text", "text": "Hello"]]]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> written on the Mac", "< Hello"] }, "\(o.words)")
    }

    @Test func aSideChatThatStillExistsIsOfferedFirst() async throws {
        let o = try await open(Self.side)
        defer { o.close() }
        o.mac.on("chat.send") { $0["expectedSessionId"] == nil ? .ok(["status": "started"])
            : .no("CHAT_GONE", Self.words, details: ["code": "CHAT_GONE", "reason": "startedOver"]) }
        o.chat.send("for this chat")
        let bubble = try #require(o.chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.hqLine(bubble) == .lost(Self.words, main: true, stray: false) })
        #expect(o.chat.hqChoices(bubble) == [.here, .main])
        o.chat.hqSendOn(bubble, .here)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 2 && o.chat.hqLine(bubble) == nil })
        #expect(o.mac.seen("chat.send").last?["sessionKey"]?.string == Self.side)
        #expect(o.chat.messages.contains { $0.id == bubble })
    }

    /// The Mac ends a message that was never read, too, and it keeps its id when it is sent again.
    @Test func whatIsSentAgainShowsItsReply() async throws {
        let o = try await open(Self.side)
        defer { o.close() }
        func chat(_ id: String, _ seq: Int, _ state: String, _ text: String = "") {
            o.mac.event("chat", ["runId": .string(id), "sessionKey": .string(Self.side), "seq": .number(Double(seq)), "state": .string(state),
                                 "deltaText": .string(text), "message": ["role": "assistant", "content": [["type": "text", "text": .string(text)]]]])
        }
        try await busy(o, Self.side)
        let id = o.sent[1]
        o.page.set(Page(session: "s-2"))
        chat(o.sent[0], 2, "aborted")
        chat(id, 1, "aborted")
        reset(o, Self.side, notRead: [id])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> waits behind"] }, "\(o.words)")
        let bubble = try #require(o.chat.messages.last?.id)
        o.chat.hqSendOn(bubble, .here)
        try #require(await BotsTest.waitUntil(.seconds(10)) { o.sent == [o.sent[0], id, id] })
        var message = try #require(Self.row("user", "waits behind", seq: 1).object)
        message["__openclaw"] = ["id": "m-1", "seq": 1, "runId": .string(id), "sent": ["id": .string(id), "waiting": false]]
        o.mac.event("agent", ["stream": "user", "sessionKey": .string(Self.side), "data": ["message": .object(message)]])
        chat(id, 1, "delta", "Here you go")
        chat(id, 2, "final", "Here you go")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> waits behind", "< Here you go"] && !o.chat.isRunning }, "\(o.words)")
    }

    @Test func aMessageTheBotReadIsNotCalledUnsent() async throws {
        let o = try await open()
        defer { o.close() }
        let read = "Your Bot read this message before the chat was started over."
        o.mac.on("chat.send") { _ in .no("CHAT_GONE", read, details: ["code": "CHAT_GONE", "reason": "startedOver", "read": true]) }
        o.chat.send("was read")
        let bubble = try #require(o.chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.chat.messages.contains { $0.id == bubble } })
        #expect(o.notices.value == [read] && o.chat.hqLine(bubble) == nil)
        #expect(HQMacOutbox.stored(accountId: o.client.account.id).isEmpty)
    }

    @Test func anArchivedChatSaysSoAtOnce() async throws {
        let o = try await open(Self.side)
        defer { o.close() }
        let words = "Restore this chat before sending a message."
        o.mac.on("chat.send") { _ in .no("CHAT_ARCHIVED", words, details: ["code": "CHAT_ARCHIVED"]) }
        o.chat.send("hello")
        let bubble = try #require(o.chat.messages.last?.id)
        #expect(await BotsTest.waitUntil(.seconds(2)) { o.chat.hqLine(bubble) == .refused(words) })
        try? await Task.sleep(for: .milliseconds(3500))
        #expect(o.sent.count == 1, "it is not tried again by itself")
        o.mac.on("chat.send") { _ in .ok(["status": "started"]) }
        o.chat.hqSendAgain(bubble)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 2 && o.chat.hqLine(bubble) == nil })
        #expect(Set(o.sent).count == 1)
    }

    @Test func anUnreadMessageKeepsItsFile() async throws {
        let o = try await open()
        defer { o.close(); AttachmentCenter.signedOut(accountId: o.client.account.id) }
        let center = o.chat.attachmentCenter, bytes = Data("Hello".utf8), id = UUID().uuidString
        _ = try center.staging.write(bytes, id: id, name: "note.txt")
        let draft = DraftAttachment(id: id, kind: .file, name: "note.txt", localFile: "\(id)/note.txt", byteSize: Int64(bytes.count),
                                    typeIdentifier: "public.plain-text", upload: .waiting)
        center.add(draft, scope: o.chat.draftScope, profile: "otto")
        _ = center.takeForSend(o.chat.draftScope)
        o.mac.on("chat.send") { .ok(["runId": $0["idempotencyKey"] ?? "", "status": "queued"]) }
        o.chat.send("with a file", attachments: [draft])
        // The phone let go of its own copy.
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 1 && !center.staging.exists(draft) })
        o.page.set(Page(session: "s-2"))
        reset(o, notRead: o.sent)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.words == ["> with a file"] }, "\(o.words)")
        o.chat.hqSendOn(try #require(o.chat.messages.last?.id), .here)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.sent.count == 2 })
        #expect(o.mac.seen("chat.send").last?["attachments"]?[0]?["content"]?.string == bytes.base64EncodedString())
    }

    /// A saved copy of the old conversation has the same numbers as the new one.
    @Test func olderMessagesOfTheOldConversationDoNotStayAbove() async throws {
        let o = try await open()
        defer { o.close() }
        let shown = o.chat.messages
        #expect(shown.count == 2 && o.chat.hqSameChat(HydratedPage(messages: shown, meta: [:])))
        var other = shown
        for i in other.indices { other[i].timestamp = Date() }
        #expect(!o.chat.hqSameChat(HydratedPage(messages: other, meta: [:])))
    }

    // MARK: A changed right

    @Test func aChangedRightCountsAtOnce() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        try? await Task.sleep(for: .milliseconds(500))
        let before = mac.seen("agents.list").count
        #expect(!client.desk.isReadOnly("otto"))
        mac.on("agents.list") { _ in .ok(TalkingMac.agents(readOnly: true)) }
        for _ in 0..<5 { mac.event("agents.changed", ["reason": "phone"]) }
        #expect(await BotsTest.waitUntil(.seconds(5)) { client.desk.isReadOnly("otto") })
        try? await Task.sleep(for: .milliseconds(500))
        #expect(mac.seen("agents.list").count - before <= 2, "news that comes together is one question")
        mac.on("agents.list") { _ in .ok(TalkingMac.agents()) }
        mac.event("agents.changed", [:])
        #expect(await BotsTest.waitUntil(.seconds(5)) { !client.desk.isReadOnly("otto") })
    }

    // MARK: Another clock

    /// Seconds the Mac's clock is ahead of the phone's.
    @Test(arguments: [-1860.0, 0, 1860]) func aRequestEndsByTheMacsClock(_ skew: Double) async throws {
        let mac = try await TalkingMac(skew: skew)
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let now = (Date().timeIntervalSince1970 + skew) * 1000
        for (id, left) in [("new", 1_800_000.0), ("over", -5_000)] {
            guard case .object(var row) = TalkingMac.request(id) else { return }
            row["expiresAtMs"] = .number(now + left)
            mac.event("exec.approval.requested", .object(row))
        }
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.desk.ids.count == 2 })
        #expect(client.desk.approval("new")?.isOpen() == true)
        #expect(client.desk.approval("over")?.isOpen() == false)
    }

    // MARK: Words

    @Test func aChangeThatDidNotArriveNamesTheMac() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        mac.on("sessions.patch") { _ in .no("CONFLICT", "Wait for this reply to finish, or stop it first.") }
        func rename() async -> any Error {
            do { try await SessionWrite.patch(client, id: Self.side, profile: "otto", ["title": "Garden"]); return CancellationError() } catch { return error }
        }
        #expect(SessionActionText.reason(await rename(), for: client.account) == "Wait for this reply to finish, or stop it first.")
        mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(20)) { client.connectionState != .ready })
        let away = await rename()
        #expect(SessionActionText.reason(away, for: client.account) == "Can’t reach your Mac. It may be asleep, or HQ is closed.")
        #expect(SessionActionText.plain(away, for: client.account) == "Can’t reach your Mac. It may be asleep, or HQ is closed.")
        do { _ = try await client.call("session.reset", ["session_id": .string(Self.side)], timeout: .seconds(5)); Issue.record("it is away") } catch {
            #expect(SessionActionText.reason(error, for: client.account) == SessionActionText.reason(away, for: client.account))
        }
        let errors: [any Error] = [away, GatewayFailure.offline, GatewayFailure.timeout, HTTPError(status: 404, body: nil), HTTPError(status: 502, body: "x"), HTTPError(status: 500, body: nil),
                                   RPCError(code: -32601, message: "unknown method: sessions.patch", data: nil), URLError(.timedOut)]
        for error in errors {
            let said = SessionActionText.reason(error, for: client.account)
            for word in ["gateway", "Hermes", "OpenClaw", "Tailscale", "method"] { #expect(!said.localizedCaseInsensitiveContains(word), "\(said)") }
        }
        // Every other account keeps its words.
        let other = mac.client(hq: false)
        defer { other.shutdown() }
        #expect(SessionActionText.reason(GatewayFailure.timeout, for: other.account) == SessionActionText.reason(GatewayFailure.timeout))
    }

    @Test func itIsTheMacThatIsAway() async throws {
        let o = try await open()
        defer { o.close() }
        let menu = ModelMenuContext(chat: o.chat, prefs: ModelPrefs(accountId: o.client.account.id))
        #expect(menu.input().offlineWord == "Mac away")
        var input = menu.input()
        input.offline = true
        #expect(ModelMenuModel.build(input).quick.first?.subtitle == "Mac away")
        #expect(SessionInfoRows.gatewayNote(.offline(reason: ""), onMac: true) == "Mac away" && SessionInfoRows.gatewayNote(.offline(reason: "")) == "Offline")
        o.chat.connection = .offline(reason: "asleep")
        #expect(o.chat.computeStatus() == "Mac away")
    }
} }
