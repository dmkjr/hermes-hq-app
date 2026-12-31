// Edit and Regenerate as the Mac really does them: the news that the chat is a new one, the message again under the id of
// the request, the reply, and a page that comes sooner or much later than all of that.

import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("While the Mac changes a chat", .serialized) struct Changing {
    /// Answers `chat.history` and `chat.rewind` like HQ on a Mac, one conversation after the other.
    private nonisolated final class Host: @unchecked Sendable {
        struct State {
            var session = "s-1", rows: [JSONValue], running: String? = nil, text = "", steps: [JSONValue] = [], late = 0.0, receipts: [JSONValue] = []
        }
        let mac: TalkingMac
        let state: Locked<State>

        init(_ rows: [JSONValue]) async throws {
            mac = try await TalkingMac(extra: ["chat.rewind", "sessions.branch"], features: ["session.look", "thinking"])
            state = Locked(State(rows: rows))
            let state = state
            mac.on("chat.history") { params in
                let now = state.value
                var page = TalkingMac.history(now.rows, running: now.running, text: now.text, steps: now.steps).object ?? [:]
                page["sessionId"] = .string(now.session)
                page["sessionKey"] = params["sessionKey"] ?? .string(TalkingMac.chat)
                let wanted = params["inputRunIds"]?.array ?? []
                page["inputReceipts"] = .array(now.receipts.filter { row in wanted.contains { $0 == row["runId"] } })
                return now.late == 0 ? .ok(.object(page)) : .late(now.late, .object(page))
            }
        }

        static func row(_ role: String, _ seq: Int, _ text: String, run: String) -> JSONValue {
            var mark: [String: JSONValue] = ["id": .string("m-\(run)-\(role)"), "seq": .number(Double(seq)), "runId": .string(run)]
            if role == "user" { mark["sent"] = ["id": .string(run)] }
            return ["role": .string(role), "timestamp": .number(1_790_000_000_000 + Double(seq) * 1000), "__openclaw": .object(mark),
                    "content": [["type": "text", "text": .string(text)]]]
        }
        static let talk = [row("user", 1, "Plan my day", run: "hqm-1"), row("assistant", 2, "Done.", run: "hqm-1"),
                           row("user", 3, "And the weather?", run: "hqm-2"), row("assistant", 4, "Rain.", run: "hqm-2")]

        /// From now on it changes the chat when asked to, and says so in its own order.
        func rewinds(answerLate: Double = 0) {
            mac.on("chat.rewind") { [self] params in
                let id = params["idempotencyKey"]?.string ?? ""
                let said = params["message"]?.string ?? "And the weather?"
                state.mutate {
                    $0.session = "s-2"
                    $0.rows = Array(Self.talk.prefix(2)) + [Self.row("user", 3, said, run: id)]
                    $0.running = id
                }
                let done: JSONValue = ["sessionId": "s-2", "cut": 2, "runId": .string(id), "status": "started",
                                       "entry": ["key": .string(TalkingMac.chat), "sessionId": "s-2"]]
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.02) { [self] in
                    mac.event("sessions.changed", ["action": "reset", "reason": "startedOver", "change": "rewind", "sessionKey": .string(TalkingMac.chat),
                                                   "agentId": "otto", "sessionId": "s-2", "previousSessionId": "s-1", "notRead": []])
                    mac.event("agent", ["runId": .string(id), "sessionKey": .string(TalkingMac.chat), "stream": "user",
                                        "data": ["message": Self.row("user", 3, said, run: id)]])
                }
                return answerLate == 0 ? .ok(done) : .late(answerLate, done)
            }
        }
        func says(_ run: String, _ whole: String, _ chunk: String, seq: Int, _ state: String = "delta") {
            self.state.mutate { $0.text = whole }
            mac.event("chat", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "seq": .number(Double(seq)),
                               "state": .string(state), "deltaText": .string(chunk),
                               "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]])
        }
        func calls(_ run: String, seq: Int) {
            state.mutate {
                $0.steps = [["role": "assistant", "content": [["type": "toolCall", "id": "call-1", "name": "run_command", "arguments": ["command": "date"]]],
                             "timestamp": 1_790_000_005_000, "__openclaw": ["id": "m-9:calls", "seq": 4, "runId": .string(run), "present": true]]]
            }
            mac.event("agent", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "stream": "tool", "seq": .number(Double(seq)),
                                "data": ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "date"]]])
        }
        /// The reply is saved, and then its end is told.
        func ends(_ run: String, _ text: String, seq: Int) {
            state.mutate {
                $0.rows.append(Self.row("assistant", 4, text, run: run))
                ($0.running, $0.text, $0.steps) = (nil, "", [])
            }
            mac.event("chat", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "seq": .number(Double(seq)),
                               "state": "final", "deltaText": "", "message": ["role": "assistant", "content": [["type": "text", "text": .string(text)]]]])
        }
    }

    @MainActor private final class Open {
        let host: Host, client: OpenClawGatewayClient, chat: LiveChatSession
        init(_ host: Host, _ client: OpenClawGatewayClient, _ chat: LiveChatSession) { (self.host, self.client, self.chat) = (host, client, chat) }
        func close() {
            chat.stopObserving()
            chat.stopListening()
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            host.mac.stop()
        }
        var lines: [String] {
            chat.messages.map { message in
                (message.role == .user ? "> " : "< ") + message.parts.compactMap { part in
                    switch part {
                    case .text(let text): ChatText.trimmed(text)
                    case .tool(let call): "[\(call.id) \(call.state)]"
                    default: nil
                    }
                }.filter { !$0.isEmpty }.joined(separator: " ")
            }
        }
        /// Every look of the chat over a time, each once.
        func watch(_ seconds: Double) async -> [[String]] {
            var seen: [[String]] = []
            let end = ContinuousClock.now + .seconds(seconds)
            while ContinuousClock.now < end {
                if seen.last != lines { seen.append(lines) }
                try? await Task.sleep(for: .milliseconds(20))
            }
            return seen
        }
        func rewind(_ edit: Bool) throws {
            if edit {
                let id = try #require(chat.messages.last { $0.role == .user }?.id)
                #expect(chat.hqEdit(id, to: "And the news?") { Issue.record("\($0)") })
            } else { #expect(chat.hqRegenerate { Issue.record("\($0)") }) }
        }
    }

    private func open(_ rows: [JSONValue] = Host.talk, stored: String? = TalkingMac.chat) async throws -> Open {
        let host = try await Host(rows)
        let client = host.mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: stored, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: stored != nil ? nil : {
            try await SessionCreate.call(client, profile: "otto", ["profile": "otto"], folder: nil, timeout: .seconds(20), threadSeed: [])["stored_session_id"]?.string ?? ""
        }, startsNew: stored == nil)
        chat.start()
        try #require(await BotsTest.waitUntil(.seconds(20)) { chat.connection == .ready && chat.messages.count == rows.count })
        if stored != nil { try #require(await BotsTest.waitUntil(.seconds(10)) { chat.hq.session != nil }) }
        return Open(host, client, chat)
    }

    /// The message shows once, and what the Bot does then stays, however long the page takes.
    @Test(arguments: [0.15, 3], [true, false]) func theMessageShowsOnceAndItsStepStays(_ late: Double, _ edit: Bool) async throws {
        let o = try await open()
        defer { o.close() }
        o.host.state.mutate { $0.late = late }
        o.host.rewinds(answerLate: 0.05)
        try o.rewind(edit)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.host.mac.seen("chat.rewind").isEmpty })
        let run = try #require(o.host.mac.seen("chat.rewind").first?["idempotencyKey"]?.string), asked = "> " + (edit ? "And the news?" : "And the weather?")
        try? await Task.sleep(for: .milliseconds(80))
        o.host.says(run, "I look.", "I look.", seq: 1)
        o.host.calls(run, seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(5)) { o.lines.last?.contains("call-1") == true }, "\(o.lines)")
        let seen = await o.watch(late + 1.5)
        for lines in seen {
            #expect(lines.filter { $0 == asked }.count == 1 && lines.count == 4, "\(lines)")
            #expect(lines.last == "< I look. [call-1 running]" || lines.last == "< [call-1 running] I look.", "\(lines)")
        }
        o.host.state.mutate { $0.late = 0.1 }
        o.host.mac.event("agent", ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "stream": "tool", "seq": 3,
                                   "data": ["phase": "result", "toolCallId": "call-1", "name": "run_command", "result": "Thursday", "isError": false]])
        o.host.ends(run, "I look.\n\nSun.", seq: 4)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.chat.isRunning })
        try? await Task.sleep(for: .seconds(1))
        #expect(o.lines.count == 4 && o.lines[2] == asked && o.lines.last?.hasSuffix("Sun.") == true, "\(o.lines)")
        #expect(o.chat.hqCanRewind && o.chat.hqCanRegenerate)
    }

    /// The end of the new reply comes before the page is read, on its way, or after it. The answer is there once.
    @Test(arguments: [0.05, 0.6, 1.6], [true, false]) func theAnswerShowsOnce(_ ends: Double, _ edit: Bool) async throws {
        let o = try await open()
        defer { o.close() }
        o.host.state.mutate { $0.late = 0.5 }
        o.host.rewinds()
        try o.rewind(edit)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.host.mac.seen("chat.rewind").isEmpty })
        let run = try #require(o.host.mac.seen("chat.rewind").first?["idempotencyKey"]?.string)
        try? await Task.sleep(for: .milliseconds(40))
        o.host.says(run, "Sun", "Sun", seq: 1)
        try? await Task.sleep(for: .seconds(ends))
        o.host.ends(run, "Sun.", seq: 2)
        let seen = await o.watch(4)
        #expect(seen.allSatisfy { $0.count <= 4 && $0.filter { $0.hasPrefix("< Sun") }.count <= 1 }, "\(seen)")
        #expect(o.lines == ["> Plan my day", "< Done.", "> " + (edit ? "And the news?" : "And the weather?"), "< Sun."], "\(o.lines)")
        #expect(!o.chat.isRunning)
    }

    /// The news of the end can also come after the page that holds the whole reply.
    @Test func lateNewsOfAReplyThatIsThereChangesNothing() async throws {
        let o = try await open()
        defer { o.close() }
        let before = o.lines
        o.host.says("hqm-2", "Rain.", "Rain.", seq: 7, "final")
        o.host.mac.event("agent", ["runId": "hqm-2", "sessionKey": .string(TalkingMac.chat), "stream": "tool", "seq": 8,
                                   "data": ["phase": "result", "toolCallId": "call-7", "name": "run_command", "result": "x", "isError": false]])
        let seen = await o.watch(2)
        #expect(seen == [before], "\(seen)")
    }

    @Test func aRefusalPutsTheMessageBackUnderItsOwnId() async throws {
        let o = try await open()
        defer { o.close() }
        let ids = o.chat.messages.map(\.id), before = o.lines
        o.host.mac.on("chat.rewind") { _ in .no("CONFLICT", "This chat has changed.") }
        var said: String?
        #expect(o.chat.hqEdit(ids[2], to: "And the news?") { said = $0 })
        #expect(await BotsTest.waitUntil(.seconds(10)) { said != nil })
        #expect(o.lines == before && o.chat.messages.map(\.id) == ids, "\(o.lines)")
    }

    // MARK: A message written meanwhile

    @Test func aMessageWrittenDuringAnEditGoesToTheChangedChat() async throws {
        let o = try await open()
        defer { o.close() }
        o.host.rewinds(answerLate: 1)
        try o.rewind(true)
        o.chat.send("and one more")
        #expect(o.lines.suffix(2) == ["> And the news?", "> and one more"], "\(o.lines)")
        try? await Task.sleep(for: .milliseconds(600))
        #expect(o.host.mac.seen("chat.send").isEmpty, "it waits for the new chat")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.host.mac.seen("chat.send").count == 1 })
        #expect(o.host.mac.seen("chat.send").first?["expectedSessionId"] == "s-2")
        try? await Task.sleep(for: .milliseconds(500))
        #expect(o.lines.filter { $0 == "> and one more" }.count == 1, "\(o.lines)")
    }

    @Test func afterARefusedEditItGoesToTheChatAsItWas() async throws {
        let o = try await open()
        defer { o.close() }
        o.host.mac.on("chat.rewind") { _ in .no("CONFLICT", "This chat has changed.") }
        #expect(o.chat.hqEdit(o.chat.messages[2].id, to: "And the news?") { _ in })
        o.chat.send("and one more")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.host.mac.seen("chat.send").count == 1 })
        #expect(o.host.mac.seen("chat.send").first?["expectedSessionId"] == "s-1")
        #expect(o.lines == ["> Plan my day", "< Done.", "> And the weather?", "< Rain.", "> and one more"], "\(o.lines)")
    }

    /// The words follow what happened: changed is not started over.
    @Test(arguments: [true, false]) func aMessageOfAChangedChatSaysSo(_ changed: Bool) async throws {
        let o = try await open()
        defer { o.close() }
        o.host.mac.on("chat.send") { _ in
            var details: [String: JSONValue] = ["code": "CHAT_GONE", "reason": "startedOver"]
            if changed { details["change"] = "rewind" }
            return .no("CHAT_GONE", "This chat was started over, so your message was not sent.", details: .object(details))
        }
        o.chat.send("hello")
        let bubble = try #require(o.chat.messages.last?.id)
        let words = "This chat was \(changed ? "changed" : "started over"), so your message was not sent."
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.hqLine(bubble) == .lost(words, main: true, stray: false) }, "\(String(describing: o.chat.hqLine(bubble)))")
    }

    // MARK: A chat that began here

    @Test func aChatStartedOnThisPhoneCanBeChangedToo() async throws {
        let o = try await open([], stored: nil)
        defer { o.close() }
        o.host.state.mutate { $0.session = "s-7" }
        o.host.mac.on("sessions.create") { .ok(["key": $0["key"] ?? "agent:otto:hq-new", "sessionId": "s-7"]) }
        o.chat.send("Plan my day")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.host.mac.seen("chat.send").count == 1 })
        let sent = try #require(o.host.mac.seen("chat.send").first), run = try #require(sent["idempotencyKey"]?.string), key = try #require(sent["sessionKey"]?.string)
        o.host.state.mutate { $0.rows = [Host.row("user", 1, "Plan my day", run: run), Host.row("assistant", 2, "Done.", run: run)] }
        o.host.mac.event("chat", ["runId": .string(run), "sessionKey": .string(key), "agentId": "otto", "seq": 1, "state": "final", "deltaText": "Done.",
                                  "message": ["role": "assistant", "content": [["type": "text", "text": "Done."]]]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines == ["> Plan my day", "< Done."] && !o.chat.isRunning }, "\(o.lines)")
        #expect(await BotsTest.waitUntil(.seconds(5)) { o.chat.hqCanRewind && o.chat.hqCanRegenerate }, "session \(o.chat.hq.session ?? "-")")
        #expect(o.chat.hqCanRewind(try #require(o.chat.messages.first?.id)))
    }
} }
