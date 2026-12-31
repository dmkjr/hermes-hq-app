// What a Bot on the person's Mac did on the way to its answer: the line while it works, the folded line after it, and
// the same again when the chat is opened later. The Mac's own order: words, a call, its result, a call without words,
// its result, the answer.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("What a Bot on your Mac did", .serialized) struct Steps {
    private nonisolated static let run = "hqm-11111111-2222-3333-4444-555555555555"
    private nonisolated static let note = "I’ll check MEMORY.md directly…"
    private nonisolated static let answer = "The notes have two entries."

    private nonisolated static func row(_ role: String, _ id: String, _ seq: Double, _ fields: [String: JSONValue]) -> JSONValue {
        var out: [String: JSONValue] = ["role": .string(role), "timestamp": .number(1_790_000_000_000 + seq * 1000),
                                        "__openclaw": ["id": .string(id), "seq": .number(seq), "runId": .string(run)]]
        out.merge(fields) { $1 }
        return .object(out)
    }
    private nonisolated static func call(_ id: String, _ seq: Double, _ call: String, _ command: String) -> JSONValue {
        row("assistant", id + ":calls", seq, ["content": [["type": "toolCall", "id": .string(call), "name": "run_command",
                                                          "arguments": ["command": .string(command)]]]])
    }
    private nonisolated static func result(_ id: String, _ seq: Double, _ call: String, _ text: String) -> JSONValue {
        row("toolResult", id, seq, ["toolCallId": .string(call), "toolName": "run_command", "isError": false,
                                    "content": [["type": "text", "text": .string(text)]]])
    }
    /// As `host.ts` writes them.
    private nonisolated static func rows(upTo count: Int = 7) -> [JSONValue] {
        Array([
            row("user", "m-1", 1, ["content": [["type": "text", "text": "What is in your notes?"]], "idempotencyKey": .string(run),
                                   "__openclaw": ["id": "m-1", "seq": 1, "runId": .string(run), "idempotencyKey": .string(run),
                                                  "sent": ["id": .string(run)]]]),
            row("assistant", "m-2", 2, ["content": [["type": "text", "text": .string(note)]]]),
            call("m-2", 2, "call-1", "cat MEMORY.md"),
            result("m-3", 3, "call-1", "# Notes"),
            call("m-4", 4, "call-2", "wc -l MEMORY.md"),
            result("m-5", 5, "call-2", "2 MEMORY.md"),
            row("assistant", "m-6", 6, ["content": [["type": "text", "text": .string(answer)]]]),
        ].prefix(count))
    }

    /// The note and the first of the reply's calls and results, as the Mac tells them while it still works.
    private nonisolated static func steps(_ count: Int) -> [JSONValue] {
        count == 0 ? [] : Array(rows()[1..<(2 + count)])
    }

    private nonisolated static func renamed(_ v: JSONValue, _ run: String) -> JSONValue {
        let text = String(decoding: (try? v.encoded()) ?? Data(), as: UTF8.self).replacingOccurrences(of: Self.run, with: run)
        return (try? JSONValue.parse(Data(text.utf8))) ?? v
    }

    private final class Open {
        let mac: TalkingMac, client: OpenClawGatewayClient, chat: LiveChatSession, screen: ChatViewController, window: UIWindow, store: ActivityStore
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chat: LiveChatSession, _ screen: ChatViewController, _ window: UIWindow, _ store: ActivityStore) {
            (self.mac, self.client, self.chat, self.screen, self.window, self.store) = (mac, client, chat, screen, window, store)
        }
        @MainActor func close() {
            window.isHidden = true
            window.rootViewController = nil   // a hidden window stays in its scene, and would lay this page out in later tests
            chat.stopObserving()
            chat.stopListening()
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            mac.stop()
        }
        /// Every line on screen, the newest last.
        @MainActor var lines: [String] {
            screen.view.layoutIfNeeded()
            return screen.model.shown.reversed().map { row in
                switch row.kind {
                case .bubble(let b): (b.mine ? "> " : "< ") + b.text
                case .toolRun(let t): "[\(t.line?.title ?? "steps")] \(t.tools.map(\.name).joined(separator: ","))"
                case .waiting(let w): "… " + w.label
                default: "?"
                }
            }
        }
        @MainActor func picture(_ name: String) {
            guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
            try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
        }
    }

    private func open(_ history: JSONValue) async throws -> Open {
        let mac = try await TalkingMac()
        mac.on("chat.history") { _ in .ok(history) }
        return try await open(mac, makeTempCache())
    }

    private func open(_ mac: TalkingMac, _ cache: TranscriptCache,
                      page: (LiveChatSession) throws -> ChatViewController = { ChatViewController(session: $0) }) async throws -> Open {
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: cache, resolveSessionId: nil)
        let store = ActivityStore(client: client)   // as the app does it
        store.start()
        store.setAppActive(true)
        chat.activityLink.store = store
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let screen = try page(chat)
        window.rootViewController = UINavigationController(rootViewController: screen)
        window.makeKeyAndVisible()
        try #require(await BotsTest.waitUntil(.seconds(20)) { !mac.seen("chat.history").isEmpty && chat.connection == .ready })
        try? await Task.sleep(for: .milliseconds(400))
        return Open(mac, client, chat, screen, window, store)
    }

    private func tool(_ o: Open, _ data: JSONValue, seq: Double) {
        o.mac.event("agent", ["runId": .string(Self.run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "sessionId": "s-1",
                              "seq": .number(seq), "stream": "tool", "data": data])
    }
    private func says(_ o: Open, _ whole: String, _ chunk: String, seq: Double, state: String = "delta") {
        o.mac.event("chat", ["runId": .string(Self.run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "sessionId": "s-1",
                             "seq": .number(seq), "state": .string(state), "deltaText": .string(chunk),
                             "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]])
    }

    @Test func aChatOpenedLaterShowsWhatTheBotDid() async throws {
        let o = try await open(TalkingMac.history(Self.rows()))
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains { $0.hasSuffix("terminal,terminal") } }, "\(o.lines)")
        #expect(o.lines.last == "< " + Self.answer, "\(o.lines)")
        o.picture("steps-reopened")
    }

    @Test func eachStepShowsWhileItRunsAndFoldsAfterTheReply() async throws {
        let o = try await open(TalkingMac.history([]))
        defer { o.close() }
        o.mac.event("agent", ["runId": .string(Self.run), "sessionKey": .string(TalkingMac.chat), "stream": "user",
                              "data": ["message": Self.rows()[0]]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains("> What is in your notes?") }, "\(o.lines)")
        says(o, Self.note, Self.note, seq: 1)
        tool(o, ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "cat MEMORY.md"]], seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        o.picture("steps-live")
        tool(o, ["phase": "result", "toolCallId": "call-1", "name": "run_command", "result": "# Notes", "isError": false, "durationMs": 40], seq: 3)
        tool(o, ["phase": "start", "toolCallId": "call-2", "name": "run_command", "args": ["command": "wc -l MEMORY.md"]], seq: 4)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("wc") == true }, "\(o.lines)")
        tool(o, ["phase": "result", "toolCallId": "call-2", "name": "run_command", "result": "2 MEMORY.md", "isError": false, "durationMs": 20], seq: 5)
        says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        o.mac.on("chat.history") { _ in .ok(TalkingMac.history(Self.rows())) }
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains { $0.hasSuffix("terminal,terminal") } }, "\(o.lines)")
        try? await Task.sleep(for: .seconds(3))
        #expect(o.lines.contains { $0.hasSuffix("terminal,terminal") }, "still there once the chat was read again: \(o.lines)")
        #expect(o.lines.last == "< " + Self.answer, "\(o.lines)")
        o.picture("steps-done")
    }

    /// Written on this phone, as the person did it.
    @Test func aMessageFromThisPhoneShowsItsStepsToo() async throws {
        let o = try await open(TalkingMac.history([]))
        defer { o.close() }
        o.chat.send("What is in your notes?")
        #expect(await BotsTest.waitUntil(.seconds(10)) { !o.mac.seen("chat.send").isEmpty })
        let run = try #require(o.mac.seen("chat.send").first?["idempotencyKey"]?.string)
        let rows = Self.rows().map { Self.renamed($0, run) }
        func event(_ name: String, _ stream: String?, _ fields: [String: JSONValue], _ seq: Double) {
            var p: [String: JSONValue] = ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "sessionId": "s-1", "seq": .number(seq)]
            if let stream { p["stream"] = .string(stream) }
            p.merge(fields) { $1 }
            o.mac.event(name, .object(p))
        }
        func says(_ whole: String, _ chunk: String, _ seq: Double, _ state: String = "delta") {
            event("chat", nil, ["state": .string(state), "deltaText": .string(chunk),
                                "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]], seq)
        }
        event("agent", "user", ["data": ["message": rows[0]]], 1)
        says(Self.note, Self.note, 2)
        event("agent", "tool", ["data": ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "cat MEMORY.md"]]], 3)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        event("agent", "tool", ["data": ["phase": "result", "toolCallId": "call-1", "name": "run_command", "result": "# Notes", "isError": false]], 4)
        event("agent", "tool", ["data": ["phase": "start", "toolCallId": "call-2", "name": "run_command", "args": ["command": "wc -l MEMORY.md"]]], 5)
        event("agent", "tool", ["data": ["phase": "result", "toolCallId": "call-2", "name": "run_command", "result": "2 MEMORY.md", "isError": false]], 6)
        says(Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, 7)
        o.mac.on("chat.history") { _ in .ok(TalkingMac.history(rows)) }
        says(Self.note + "\n\n" + Self.answer, "", 8, "final")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains { $0.hasSuffix("terminal,terminal") } }, "\(o.lines)")
        try? await Task.sleep(for: .seconds(3))
        #expect(o.lines.contains { $0.hasSuffix("terminal,terminal") }, "\(o.lines)")
    }

    /// The line was gone while the reply took up a message from the Mac's own window.
    @Test func aMessageTakenUpWhileThePhoneWasAwayStandsInItsPlace() async throws {
        let o = try await open(TalkingMac.history([Self.rows()[0]], running: Self.run))
        defer { o.close() }
        says(o, Self.note, Self.note, seq: 1)
        tool(o, ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "cat MEMORY.md"]], seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        o.mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.client.connectionState != .ready })
        let other = Self.row("user", "m-4", 4, ["content": [["type": "text", "text": "The tasks too"]], "idempotencyKey": "from-mac",
                                                "__openclaw": ["id": "m-4", "seq": 4, "runId": .string(Self.run), "sent": ["id": "from-mac"]]])
        let more = [Self.row("assistant", "m-5", 5, ["content": [["type": "text", "text": "Now the tasks."]]]),
                    Self.call("m-5", 5, "call-2", "wc -l TASKS.md")]
        o.mac.on("chat.history") { _ in .ok(TalkingMac.history(Self.rows(upTo: 4) + [other] + more, running: Self.run, above: Self.note,
                                                              text: Self.note + "\n\nNow the tasks.", steps: more)) }
        o.mac.away(false)
        func shape() -> [String] {
            o.chat.messages.flatMap { m in
                m.role == .user ? ["> " + m.plainText] : m.parts.compactMap { part in
                    switch part {
                    case .text(let t): ChatText.trimmed(t).isEmpty ? nil : ChatText.trimmed(t)
                    case .tool(let c): "\(c.id) \(c.state)"
                    default: nil
                    }
                }
            }
        }
        let want = ["> What is in your notes?", Self.note, "call-1 done", "> The tasks too", "Now the tasks.", "call-2 running"]
        #expect(await BotsTest.waitUntil(.seconds(20)) { shape() == want }, "\(shape())")
        try? await Task.sleep(for: .seconds(2))
        #expect(shape() == want, "\(shape())")
        #expect(o.chat.isRunning)
        tool(o, ["phase": "result", "toolCallId": "call-2", "name": "run_command", "result": "3 TASKS.md", "isError": false], seq: 9)
        #expect(await BotsTest.waitUntil(.seconds(10)) { shape() == want.dropLast() + ["call-2 done"] }, "\(shape())")
    }

    @Test func aStepThatWaitsForAYesShowsToo() async throws {
        let o = try await open(TalkingMac.history([]))
        defer { o.close() }
        o.mac.event("agent", ["runId": .string(Self.run), "sessionKey": .string(TalkingMac.chat), "stream": "user",
                              "data": ["message": Self.rows()[0]]])
        says(o, Self.note, Self.note, seq: 1)
        tool(o, ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "cat MEMORY.md"]], seq: 2)
        o.mac.event("exec.approval.requested", TalkingMac.request("ask-1", ["command": "cat MEMORY.md"]))
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        try? await Task.sleep(for: .milliseconds(600))
        o.picture("steps-waiting")
    }

    /// Opened while the Bot works: the Mac tells the steps so far beside the text, and the reply goes on from there.
    @Test func aChatOpenedWhileTheBotWorksShowsItsSteps() async throws {
        let o = try await open(TalkingMac.history(Self.rows(upTo: 1), running: Self.run, text: Self.note, steps: Self.steps(3)))
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("wc") == true }, "\(o.lines)")
        #expect(Self.shape(o.chat) == [Self.note, "call-1 done", "call-2 running"], "\(Self.shape(o.chat))")
        // Told again, as after a short break.
        tool(o, ["phase": "start", "toolCallId": "call-2", "name": "run_command", "args": ["command": "wc -l MEMORY.md"]], seq: 4)
        o.picture("steps-opened-midway")
        tool(o, ["phase": "result", "toolCallId": "call-2", "name": "run_command", "result": "2 MEMORY.md", "isError": false, "durationMs": 20], seq: 5)
        says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        o.mac.on("chat.history") { _ in .ok(TalkingMac.history(Self.rows())) }
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains { $0.hasSuffix("terminal,terminal") } }, "\(o.lines)")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last == "< " + Self.answer }, "\(o.lines)")
        #expect(Self.steps(o.chat) == 2, "each once")
    }

    /// The phone heard the note and the first call, then missed a call's result and the next call.
    @Test func aPhoneThatComesBackSeesWhatWasDoneMeanwhile() async throws {
        let work = Working(), mac = try await TalkingMac(), cache = makeTempCache()
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, cache)
        defer { o.close() }
        work.set(Self.note, steps: 1)
        says(o, Self.note, Self.note, seq: 1)
        start(o, "call-1", "cat MEMORY.md", seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { Self.shape(o.chat) == [Self.note, "call-1 running"] }, "\(Self.shape(o.chat))")
        mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.client.connectionState != .ready })
        work.set(Self.note, steps: 3)
        mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { Self.shape(o.chat) == [Self.note, "call-1 done", "call-2 running"] }, "\(Self.shape(o.chat))")
        // The same chat, opened again from what this phone kept.
        let again = LiveChatSession(client: o.client, account: o.client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                    head: nil, cache: cache, resolveSessionId: nil)
        again.start()
        defer { again.stopObserving(); again.stopListening() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { Self.shape(again) == [Self.note, "call-1 done", "call-2 running"] }, "\(Self.shape(again))")
        result(o, "call-2", "2 MEMORY.md", seq: 5)
        work.set(done: true)
        says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        await folded(o, "came back")
        #expect(Self.steps(o.chat) == 2, "\(Self.shape(o.chat))")
    }

    /// Words and steps of a running reply, joined without losing or doubling any.
    @Test func toldAndHeardStepsAreOne() {
        func call(_ id: String, _ state: ToolCall.State) -> ChatPart {
            .tool(ToolCall(id: id, name: "terminal", title: id, argsText: nil, summary: nil, state: state))
        }
        let one = HQMac.Placed(at: 3, part: call("a", .running))
        #expect(HQMac.joined([one], shown: [], text: "One") == [.text("One"), call("a", .running)])
        #expect(HQMac.joined([one], shown: [.text("One"), call("a", .done), .text(" two")], text: "One") == [.text("One"), call("a", .done), .text(" two")])
        #expect(HQMac.joined([one, .init(at: 7, part: call("b", .running))], shown: [.text("One two")], text: "One two three")
                == [.text("One"), call("a", .running), .text(" two"), call("b", .running), .text(" three")])
        // No place that fits: above everything.
        #expect(HQMac.joined([.init(at: 99, part: call("a", .done))], shown: [], text: "One") == [call("a", .done), .text("One")])
        // Counted as the Mac counts, not in letters.
        #expect(HQMac.joined([.init(at: 3, part: call("a", .done))], shown: [], text: "\u{1F600}! go") == [.text("\u{1F600}!"), call("a", .done), .text(" go")])
    }

    @Test func aStepStandsAfterTheWordsSaidBeforeIt() {
        func call(_ id: String) -> ChatPart { .tool(ToolCall(id: id, name: "terminal", title: id, argsText: nil, summary: nil, state: .done)) }
        let text = "One.\n\nTwo.\n\nThree"
        #expect(HQMac.placed([.text("One."), call("a"), .reasoning("hm"), .text("Two."), call("b")], in: text)
                == [.init(at: 4, part: call("a")), .init(at: 6, part: .reasoning("hm")), .init(at: 10, part: call("b"))])
        #expect(HQMac.placed([call("a"), .text("One.")], in: text) == [.init(at: 0, part: call("a"))], "a call without a word before it")
        // The first steps were left out for their size.
        #expect(HQMac.placed([.text("Two."), call("b")], in: text) == [.init(at: 10, part: call("b"))])
    }

    private static func shape(_ chat: LiveChatSession) -> [String] {
        (chat.messages.last { $0.role == .assistant }?.parts ?? []).map {
            switch $0 {
            case .text(let text): text
            case .tool(let call): "\(call.id) \(call.state)"
            default: "?"
            }
        }
    }

    /// Answers as the Mac does: while the reply is written its page has nothing of it but the text so far.
    private nonisolated final class Working: @unchecked Sendable {
        private let state = Locked((asked: true, done: false, text: "", steps: 0, run: Steps.run))
        /// `steps`: how many of the calls and results the Mac tells. None: an older Mac.
        func set(done: Bool = false, _ text: String = "", steps: Int = 0) {
            state.mutate { $0.done = done; $0.steps = steps; if !text.isEmpty { $0.text = text } }
        }
        /// Nothing asked yet; then `run` is.
        func fresh() { state.mutate { $0.asked = false } }
        func name(_ run: String) { state.mutate { $0.run = run; $0.asked = true } }
        func page(_ params: JSONValue) -> JSONValue {
            let now = state.value
            guard now.asked else { return TalkingMac.history([]) }
            let all = (now.done ? Steps.rows() : Steps.rows(upTo: 1)).map { Steps.renamed($0, now.run) }
            // The Mac counts its own rows: a step's words and its calls are one.
            var seqs: [Double] = []
            for row in all.reversed() where seqs.count < params["limit"]?.int ?? 90 {
                if let seq = row["__openclaw"]?["seq"]?.double, !seqs.contains(seq) { seqs.append(seq) }
            }
            var page = TalkingMac.history(all.filter { seqs.contains($0["__openclaw"]?["seq"]?.double ?? 0) }, running: now.done ? nil : now.run, text: now.text,
                                          steps: Steps.steps(now.steps).map { Steps.renamed($0, now.run) }).object ?? [:]
            page["totalMessages"] = .number(now.done ? 6 : 1)
            page["hasMore"] = .bool(seqs.count < (now.done ? 6 : 1))
            return .object(page)
        }
    }
    private func result(_ o: Open, _ id: String, _ text: String, seq: Double) {
        tool(o, ["phase": "result", "toolCallId": .string(id), "name": "run_command", "result": .string(text), "isError": false, "durationMs": 40], seq: seq)
    }
    private func start(_ o: Open, _ id: String, _ command: String, seq: Double) {
        tool(o, ["phase": "start", "toolCallId": .string(id), "name": "run_command", "args": ["command": .string(command)]], seq: seq)
    }
    private func folded(_ o: Open, _ note: Comment) async {
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains { $0.hasSuffix("terminal,terminal") } }, note)
        try? await Task.sleep(for: .seconds(3))
        #expect(o.lines.contains { $0.hasSuffix("terminal,terminal") }, note)
        #expect(o.lines.last == "< " + Self.answer, note)
        #expect(!o.lines.contains("< " + Self.note), "the note is part of the folded line")
    }

    /// Opened while a step waits for a yes, with nothing of the step in the chat's own rows yet.
    @Test func aChatOpenedInTheMiddleOfAStepHasItsStepsAfterTheReply() async throws {
        let work = Working(), mac = try await TalkingMac()
        work.set(Self.note)
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, makeTempCache())
        defer { o.close() }
        result(o, "call-1", "# Notes", seq: 3)
        start(o, "call-2", "wc -l MEMORY.md", seq: 4)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("wc") == true }, "\(o.lines)")
        result(o, "call-2", "2 MEMORY.md", seq: 5)
        work.set(done: true)
        says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        await folded(o, "opened in the middle")
    }

    /// The phone was locked while a step waited, and the whole reply came meanwhile or after it.
    @Test(arguments: [false, true]) func aPhoneThatWasAwayHasTheStepsToo(_ ended: Bool) async throws {
        let work = Working(), mac = try await TalkingMac(), cache = makeTempCache()
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, cache)
        defer { o.close() }
        work.set(Self.note)
        says(o, Self.note, Self.note, seq: 1)
        start(o, "call-1", "cat MEMORY.md", seq: 2)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        mac.away(true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.client.connectionState != .ready })
        if ended { work.set(done: true) }
        try? await Task.sleep(for: .milliseconds(500))
        mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.client.connectionState == .ready })
        try? await Task.sleep(for: .seconds(2))
        if !ended {
            #expect(o.lines.last?.contains("cat MEMORY.md") == true, "\(o.lines)")
            result(o, "call-1", "# Notes", seq: 3)
            start(o, "call-2", "wc -l MEMORY.md", seq: 4)
            result(o, "call-2", "2 MEMORY.md", seq: 5)
            work.set(done: true)
            says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
            says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        }
        await folded(o, "away, ended \(ended)")
    }

    /// Nothing of the steps was heard here: the chat was opened, or the phone came back, while the answer was written.
    @Test(arguments: [false, true]) func aChatThatHeardNoStepHasThemAfterTheReply(_ wasAway: Bool) async throws {
        let work = Working(), mac = try await TalkingMac()
        if !wasAway { work.set(Self.note) }
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, makeTempCache())
        defer { o.close() }
        if wasAway {
            says(o, Self.note, Self.note, seq: 1)
            #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.contains("< " + Self.note) }, "\(o.lines)")
            mac.away(true)
            #expect(await BotsTest.waitUntil(.seconds(10)) { o.client.connectionState != .ready })
            work.set(Self.note + "\n\nThe notes")
            mac.away(false)
            #expect(await BotsTest.waitUntil(.seconds(20)) { o.client.connectionState == .ready })
            try? await Task.sleep(for: .seconds(1))
            says(o, Self.note + "\n\n" + Self.answer, " have two entries.", seq: 6)
        } else {
            says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        }
        try? await Task.sleep(for: .milliseconds(500))
        work.set(done: true)
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        await folded(o, "none heard, away \(wasAway)")
    }

    /// The whole way of a step that asks first, on the app's own chat page: asked, allowed, gone on, answered. Then
    /// the chat is closed and opened again from what this phone kept.
    @Test(arguments: [false, true]) func aStepThatWasAllowedShowsAllTheWay(_ awayMeanwhile: Bool) async throws {
        let work = Working(), mac = try await TalkingMac(), cache = makeTempCache(), app = AppModel()
        work.fresh()
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, cache, page: { chat in
            chat.allowsManualThreads = true
            chat.menus.isBotChat = true
            return try #require(app.makeChatScreen(chat) as? ChatViewController)
        })
        defer { o.close() }
        o.chat.send("What is in your notes?")
        #expect(await BotsTest.waitUntil(.seconds(10)) { !mac.seen("chat.send").isEmpty })
        let run = try #require(mac.seen("chat.send").first?["idempotencyKey"]?.string)
        work.name(run)
        func event(_ name: String, _ stream: String?, _ fields: [String: JSONValue], _ seq: Double) {
            var p: [String: JSONValue] = ["runId": .string(run), "sessionKey": .string(TalkingMac.chat), "agentId": "otto", "sessionId": "s-1", "seq": .number(seq)]
            if let stream { p["stream"] = .string(stream) }
            p.merge(fields) { $1 }
            mac.event(name, .object(p))
        }
        func says(_ whole: String, _ chunk: String, _ seq: Double, _ state: String = "delta") {
            event("chat", nil, ["state": .string(state), "deltaText": .string(chunk),
                                "message": ["role": "assistant", "content": [["type": "text", "text": .string(whole)]]]], seq)
        }
        event("agent", "user", ["data": ["message": Self.renamed(Self.rows()[0], run)]], 1)
        says(Self.note, Self.note, 2)
        work.set(Self.note)
        event("agent", "tool", ["data": ["phase": "start", "toolCallId": "call-1", "name": "run_command", "args": ["command": "cat MEMORY.md"]]], 3)
        mac.event("exec.approval.requested", TalkingMac.request("ask-1", ["command": "cat MEMORY.md"]))
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("cat MEMORY.md") == true }, "\(o.lines)")
        if awayMeanwhile {
            mac.away(true)
            #expect(await BotsTest.waitUntil(.seconds(10)) { o.client.connectionState != .ready })
            mac.away(false)
            #expect(await BotsTest.waitUntil(.seconds(20)) { o.client.connectionState == .ready })
            try? await Task.sleep(for: .seconds(1))
        }
        mac.event("exec.approval.resolved", ["id": "ask-1", "decision": "allow-once"])
        event("agent", "tool", ["data": ["phase": "result", "toolCallId": "call-1", "name": "run_command", "result": "# Notes", "isError": false]], 4)
        event("agent", "tool", ["data": ["phase": "start", "toolCallId": "call-2", "name": "run_command", "args": ["command": "wc -l MEMORY.md"]]], 5)
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.lines.last?.contains("wc") == true }, "\(o.lines)")
        event("agent", "tool", ["data": ["phase": "result", "toolCallId": "call-2", "name": "run_command", "result": "2 MEMORY.md", "isError": false]], 6)
        says(Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, 7)
        work.set(done: true)
        says(Self.note + "\n\n" + Self.answer, "", 8, "final")
        await folded(o, "allowed, away \(awayMeanwhile)")
        o.picture("steps-allowed\(awayMeanwhile ? "-away" : "")")

        let again = LiveChatSession(client: o.client, account: o.client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                    head: nil, cache: cache, resolveSessionId: nil)
        again.start()
        defer { again.stopObserving(); again.stopListening() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { again.connection == .ready && Self.steps(again) == 2 }, "\(Self.steps(again))")
    }
    private static func steps(_ chat: LiveChatSession) -> Int {
        chat.messages.flatMap(\.parts).count { if case .tool = $0 { true } else { false } }
    }

    /// Each look of steps shows them somewhere, as with Hermes.
    @Test(arguments: ToolCallStyle.allCases) func everyStyleShowsTheSteps(_ style: ToolCallStyle) async throws {
        let before = ToolCallSettings.style
        ToolCallSettings.style = style
        defer { ToolCallSettings.style = before }
        let work = Working(), mac = try await TalkingMac()
        mac.on("chat.history") { .ok(work.page($0)) }
        let o = try await open(mac, makeTempCache())
        defer { o.close() }
        says(o, Self.note, Self.note, seq: 1)
        start(o, "call-1", "cat MEMORY.md", seq: 2)
        try? await Task.sleep(for: .seconds(1))
        if style == .header { #expect(o.chat.statusText?.contains("cat MEMORY.md") == true, "\(o.chat.statusText ?? "-")") }
        o.picture("style-\(style.rawValue)-live")
        result(o, "call-1", "# Notes", seq: 3)
        start(o, "call-2", "wc -l MEMORY.md", seq: 4)
        result(o, "call-2", "2 MEMORY.md", seq: 5)
        work.set(done: true)
        says(o, Self.note + "\n\n" + Self.answer, "\n\n" + Self.answer, seq: 6)
        says(o, Self.note + "\n\n" + Self.answer, "", seq: 7, state: "final")
        try? await Task.sleep(for: .seconds(4))
        // In Header has them in the header only, while they run. That is what the person chose.
        if style == .bottom || style == .line || style == .rows { #expect(o.lines.contains { $0.hasSuffix("terminal,terminal") }, "\(o.lines)") }
        #expect(o.lines.last == "< " + Self.answer, "\(o.lines)")
        o.picture("style-\(style.rawValue)-done")
    }
    /// A row in Sessions and in Bots tells the answer, not every step run together ("I'll check first.The notes have…").
    @Test func aRowTellsTheAnswerOnly() {
        let call = ToolCall(id: "call-1", name: "terminal", title: "Ran ls", argsText: nil, summary: "ok", state: .done)
        let worked = ChatMessage(id: "a", role: .assistant, parts: [.text(Self.note), .tool(call), .text(Self.answer)])
        let asked = ChatMessage(id: "u", role: .user, parts: [.text("Check my notes.")])
        #expect(AppModel.latestSessionPreview(in: HQMac.lastWords([asked, worked]))?.text == Self.answer)
        // Stopped in the middle of a step: what it said before is all there is.
        let stopped = ChatMessage(id: "b", role: .assistant, parts: [.text(Self.note), .tool(call)])
        #expect(AppModel.latestSessionPreview(in: HQMac.lastWords([asked, stopped]))?.text == Self.note)
        let plain = ChatMessage(id: "c", role: .assistant, parts: [.text(Self.answer)])
        #expect(HQMac.lastWords([asked, plain]) == [asked, plain])
    }
} }
