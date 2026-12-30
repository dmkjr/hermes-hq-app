import Foundation
import Synchronization
import Testing
@testable import HermesHQNative

/// The events of a gateway whose chats each count in an epoch of their own, beside the gateway process's.
/// Like Hermes, it only hands events over when it is asked with the chat's own epoch.
nonisolated private final class ReplayGateway: @unchecked Sendable {
    struct State {
        var peers: [LoopbackWebSocketServer.Peer] = []
        var sent: [String: [JSONValue]] = [:]       // by chat, in this epoch
        var epochs: [String: String] = [:]
        var attached: Set<String> = []
        var asked: [JSONValue] = []                 // each `client.hello` and `session.events.since`
    }
    let state = Mutex(State())
    /// false: Hermes before session authorities. One epoch for everything, and no `replay_epoch` on an event or answer.
    let authority: Bool
    private(set) var server: LoopbackWebSocketServer!

    init(authority: Bool = true) throws {
        self.authority = authority
        server = try LoopbackWebSocketServer(onOpen: { [weak self] in self?.opened($0) }, onRPC: { [weak self] in self?.answer($0, $1) })
    }

    private func opened(_ peer: LoopbackWebSocketServer.Peer) {
        state.withLock { $0.peers.append(peer); $0.attached = [] }
        var ready: [String: JSONValue] = ["replay_epoch": "gateway"]
        if authority { ready["session_authority"] = true; ready["resumed_handshake"] = true }
        send(peer, ["method": "event", "params": ["type": "gateway.ready", "session_id": "", "payload": .object(ready)]])
    }

    private func send(_ peer: LoopbackWebSocketServer.Peer, _ frame: [String: JSONValue]) {
        var frame = frame
        frame["jsonrpc"] = "2.0"
        peer.sendText(String(decoding: encodeJSON(.object(frame)), as: UTF8.self))
    }

    /// The chat's next event, sent when `heard`, kept for a replay either way.
    func publish(_ chat: String, heard: Bool) {
        let (peer, event) = state.withLock { s -> (LoopbackWebSocketServer.Peer?, JSONValue) in
            let seq = (s.sent[chat]?.count ?? 0) + 1
            var event: [String: JSONValue] = ["type": "message.delta", "session_id": .string(chat), "seq": .number(Double(seq)),
                                              "payload": ["text": .string("\(seq)")]]
            if authority { event["replay_epoch"] = .string(s.epochs[chat] ?? chat + "-1") }
            s.sent[chat, default: []].append(.object(event))
            return (heard ? s.peers.last : nil, .object(event))
        }
        if let peer { send(peer, ["method": "event", "params": event]) }
    }

    /// The chat's events are gone and it counts from 1 again.
    func restart(_ chat: String) { state.withLock { $0.sent[chat] = []; $0.epochs[chat] = chat + "-2" } }
    func dropSocket() { state.withLock { $0.peers.last }?.close() }

    private func since(_ chat: String, _ last: Int, _ epoch: String?) -> [String: JSONValue] {
        state.withLock { s in
            let own = authority ? s.epochs[chat] ?? chat + "-1" : "gateway"
            let sent = s.sent[chat] ?? []
            let missing = last > sent.count || (authority && epoch != own)
            var window: [String: JSONValue] = ["session_id": .string(chat), "events": .array(missing ? [] : Array(sent.dropFirst(last))),
                                               "latest_seq": .number(Double(sent.count)), "epoch": .string(own), "truncated": .bool(missing)]
            if authority { window["replay_epoch"] = .string(own); window["snapshot_required"] = .bool(missing) }
            return window
        }
    }

    private func answer(_ peer: LoopbackWebSocketServer.Peer, _ call: JSONValue) {
        guard let id = call["id"], let method = call["method"]?.string else { return }
        let params = call["params"] ?? [:]
        let chat = params["session_id"]?.string ?? ""
        var result: [String: JSONValue] = [:]
        switch method {
        case "client.hello":
            state.withLock { $0.asked.append(params) }
            let windows = (params["watermarks"]?.object ?? [:]).map { chat, last in
                JSONValue.object(since(chat, last.int ?? 0, params["session_epochs"]?[chat]?.string))
            }
            result = ["capabilities_result": [:], "per_session_replay": .array(windows), "open_requests": []]
        case "session.events.since":
            state.withLock { $0.asked.append(params) }
            result = since(chat, params["last_seen"]?.int ?? 0, params["replay_epoch"]?.string)
        case "session.resume":
            // What the chat did since the replay goes out first, then the answer.
            if state.withLock({ $0.attached.insert(chat).inserted }) { publish(chat, heard: true) }
            result = ["session_id": .string(chat), "subscription_id": "sub", "prompts": []]
        default: break
        }
        send(peer, ["id": id, "result": .object(result)])
    }
}

@Suite("After a reconnect a chat gets what it missed", .serialized)
struct ReconnectReplayTests {
    private nonisolated struct Heard { let gateway: ReplayGateway; let client: LiveGatewayClient; let events: Locked<[GatewayEvent]> }

    private func connected(authority: Bool = true, _ body: (Heard) async throws -> Void) async throws {
        let gateway = try ReplayGateway(authority: authority)
        let port = try await gateway.server.start()
        defer { gateway.server.stop() }
        let vault = Fixtures.testVault("reconnect-replay-\(UUID().uuidString)")
        defer { vault.removeAll() }
        let stored = StoredAccount(url: "http://127.0.0.1:\(port)", username: "tester",
                                   cookies: [SavedCookie(name: "s", value: "1", domain: "127.0.0.1")])
        let client = LiveGatewayClient(stored: stored, transport: HTTPTransport(), vault: vault, verified: true, watchNetwork: false)
        defer { client.shutdown() }
        let heard = Locked<[GatewayEvent]>([])
        let events = client.events()
        let listener = Task { for await event in events where event.seq != nil { heard.mutate { $0.append(event) } } }
        defer { listener.cancel() }
        try await waitFor(client, .ready, within: 8)
        try await body(Heard(gateway: gateway, client: client, events: heard))
    }

    private nonisolated func seqs(_ h: Heard, _ chat: String) -> [Int] { h.events.value.filter { $0.sessionId == chat }.compactMap(\.seq) }

    private func reconnect(_ h: Heard) async throws {
        let before = h.gateway.state.withLock { $0.asked.count }
        h.gateway.dropSocket()
        try await eventually(within: 10, "asked again after the reconnect") { h.gateway.state.withLock { $0.asked.count } > before }
        try await Task.sleep(for: .milliseconds(300))
    }

    @Test func eventsMissedWhileAwayAreHandedOver() async throws {
        try await connected { h in
            for chat in ["otto", "ivy"] { h.gateway.publish(chat, heard: true); h.gateway.publish(chat, heard: true) }
            try await eventually(within: 5, "heard live") { seqs(h, "otto") == [1, 2] && seqs(h, "ivy") == [1, 2] }
            h.gateway.publish("otto", heard: false)
            h.gateway.publish("otto", heard: false)
            try await reconnect(h)
            #expect(seqs(h, "otto") == [1, 2, 3, 4])
            #expect(seqs(h, "ivy") == [1, 2])
            let asked = try #require(h.gateway.state.withLock { $0.asked.last })
            #expect(asked["session_epochs"] == ["otto": "otto-1", "ivy": "ivy-1"])
        }
    }

    @Test func aGapOnALiveSocketIsFilled() async throws {
        try await connected { h in
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "heard live") { seqs(h, "otto") == [1] }
            h.gateway.publish("otto", heard: false)
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "the third event") { seqs(h, "otto").contains(3) }
            #expect(seqs(h, "otto") == [1, 2, 3])
        }
    }

    @Test func aChatThatCountsFromOneAgainIsHeardAndTheOthersKeepTheirPlace() async throws {
        try await connected { h in
            for _ in 0..<3 { h.gateway.publish("otto", heard: true); h.gateway.publish("ivy", heard: true) }
            try await eventually(within: 5, "heard live") { seqs(h, "otto") == [1, 2, 3] && seqs(h, "ivy") == [1, 2, 3] }
            h.gateway.restart("otto")
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "the new count") { seqs(h, "otto") == [1, 2, 3, 1] }
            h.gateway.publish("ivy", heard: false)
            h.gateway.publish("otto", heard: false)
            try await reconnect(h)
            #expect(seqs(h, "otto") == [1, 2, 3, 1, 2])
            #expect(seqs(h, "ivy") == [1, 2, 3, 4])
        }
    }

    @Test func whatComesJustBeforeTheFirstResumeIsPartOfTheCatchUp() async throws {
        try await connected { h in
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "heard live") { seqs(h, "otto") == [1] }
            h.gateway.publish("otto", heard: false)
            try await reconnect(h)
            _ = try await h.client.call("session.resume", ["session_id": "otto"], timeout: .seconds(5))
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "live again") { seqs(h, "otto").last == 4 }
            #expect(seqs(h, "otto") == [1, 2, 3, 4])
            #expect(h.events.value.map(\.replayed) == [false, true, true, false])
        }
    }

    @Test func anOlderHermesIsAskedAsBefore() async throws {
        try await connected(authority: false) { h in
            h.gateway.publish("otto", heard: true)
            try await eventually(within: 5, "heard live") { seqs(h, "otto") == [1] }
            h.gateway.publish("otto", heard: false)
            try await reconnect(h)
            #expect(seqs(h, "otto") == [1, 2])
            #expect(h.gateway.state.withLock { $0.asked } == [["session_id": "otto", "last_seen": 1]])   // it refuses words it doesn't know
        }
    }
}

@Suite("A chat keeps its own place apart from the gateway's", .serialized)
@MainActor
struct ReconnectReplayChatTests {
    private static let ready: JSONValue = ["heartbeat": true, "change_events": true, "replay_epoch": "gateway"]
    private static let note = "The lamps are on, now the porch light."
    /// A stored turn that has got as far as the note.
    private static let running: [JSONValue] = [
        ["role": "user", "content": "Turn the lights on", "row_id": 10, "timestamp": .number(Date().timeIntervalSince1970 - 20)],
        ["role": "assistant", "content": .string(note), "row_id": 11, "timestamp": .number(Date().timeIntervalSince1970 - 10),
         "finish_reason": "tool_calls",
         "tool_calls": [["id": "c0", "type": "function", "function": ["name": "terminal", "arguments": "{\"command\":\"porch\"}"]]]],
    ]

    private func event(_ type: String, _ payload: JSONValue = [:], seq: Int, epoch: String = "chat-1", sid: String, replayed: Bool = false) -> GatewayEvent {
        let frame: JSONValue = ["type": .string(type), "session_id": .string(sid), "seq": .number(Double(seq)),
                                "replay_epoch": .string(epoch), "payload": payload]
        var event = RPCFrame.event(from: frame)!
        event.replayed = replayed
        return event
    }

    private func hear(_ h: ChatHarness, _ events: [GatewayEvent]) async {
        for event in events { h.client.emit(event) }
        try? await Task.sleep(for: .milliseconds(50))
        h.session.flushChanges()
    }

    private func opened() async throws -> (ChatHarness, String) {
        let h = try ChatHarness(ready: Self.ready)
        try h.setPage("24", "perf-page-latest-24.json")
        let s = h.make()
        #expect(await h.open())
        _ = await waitUntil { s.olderTask == nil }
        return (h, try #require(s.runtimeSessionId))
    }

    private func back(_ h: ChatHarness) async {
        let before = h.client.calls("session.activate").count
        h.client.setConnection(.reconnecting(attempt: 1))
        h.client.setConnection(.ready)
        h.client.setReady(Self.ready)
        #expect(await waitUntil { h.client.calls("session.activate").count > before && !h.session.parking })
        h.session.flushChanges()
    }

    @Test func textWrittenWhileAwayShowsBeforeTheReplyEnds() async throws {
        let (h, rid) = try await opened()
        let s = h.session!
        h.client.onCall { method, _ in method == "prompt.submit" ? ["status": "streaming"] : [:] }
        s.send("Turn the lights on")
        #expect(await waitUntil { h.lastUser?.isPending == false })
        await hear(h, [event("message.start", seq: 1, sid: rid), event("message.delta", ["text": "The lamps are on,"], seq: 2, sid: rid)])
        h.client.onCall { method, params in
            switch method {
            case "session.activate": return ["session_id": .string(rid), "running": true]
            case "session.events.since":
                let known = params["replay_epoch"]?.string == "chat-1"
                let missed: JSONValue = ["type": "message.delta", "session_id": .string(rid), "seq": 3, "replay_epoch": "chat-1",
                                         "payload": ["text": " now the porch light."]]
                return ["events": known ? [missed] : [], "latest_seq": 3, "truncated": .bool(!known), "epoch": "chat-1", "replay_epoch": "chat-1"]
            default: return [:]
            }
        }
        await back(h)
        #expect(h.client.calls("session.events.since").first?.params["replay_epoch"] == "chat-1")
        #expect(s.messages.last?.plainText == Self.note)
        #expect(s.isRunning)
    }

    @Test func aChatsOwnEpochIsNoRestartOfTheGateway() async throws {
        let (h, rid) = try await opened()
        let s = h.session!
        await hear(h, [event("session.title", seq: 1, sid: rid)])
        h.client.onCall { method, _ in
            switch method {
            case "prompt.background": return ["task_id": "bg_1"]
            case "session.activate": return ["session_id": .string(rid), "running": false]
            case "session.events.since": return ["events": [], "latest_seq": 1, "truncated": true, "epoch": "chat-1", "replay_epoch": "chat-1"]
            case "session.active_list": return ["sessions": []]
            default: return [:]
            }
        }
        await s.performSlash("/bg tidy up", recordInput: true)
        #expect(s.sideTasksOut())
        await back(h)
        await back(h)
        #expect(s.sideTasksOut())
    }

    @Test func aChatThatCountsFromOneAgainStillShowsItsReply() async throws {
        let (h, rid) = try await opened()
        await hear(h, [event("session.title", seq: 40, sid: rid)])
        await hear(h, [event("message.start", seq: 1, epoch: "chat-2", sid: rid),
                       event("message.delta", ["text": .string(Self.note)], seq: 2, epoch: "chat-2", sid: rid)])
        #expect(h.session.messages.last?.plainText == Self.note)
    }

    /// Opens a chat whose stored turn has got as far as the note. `missed` goes out just before the resume's answer, which
    /// attached the chat after event number `attached`, and `reply` is stored by then.
    private func opening(running: Bool, reply: String? = nil, attached: Int, _ missed: [GatewayEvent]) async throws -> ChatHarness {
        let h = try ChatHarness(ready: Self.ready)
        let now = Date().timeIntervalSince1970, rows = Self.running
        h.setPage("24", rows: rows)
        let end: [JSONValue] = [
            ["role": "tool", "content": "ok", "tool_call_id": "c0", "row_id": 12, "timestamp": .number(now - 9)],
            ["role": "assistant", "content": .string(reply ?? ""), "row_id": 13, "timestamp": .number(now - 8), "finish_reason": "stop"],
        ]
        let s = h.make(), client = h.client, stored = h.stored
        h.client.onCall { method, _ in
            guard method == "session.resume" else { return [:] }
            missed.forEach { client.emit($0) }
            try? await Task.sleep(for: .milliseconds(100))
            if reply != nil { for limit in ["24", "120", "500"] { await h.setPage(limit, rows: rows + end) } }
            return ["session_id": "otto", "session_key": .string(stored), "running": .bool(running),
                    "replay_epoch": "chat-1", "last_sequence": .number(Double(attached))]
        }
        #expect(await h.open())
        #expect(s.runtimeSessionId == "otto")
        return h
    }

    @Test func openingAChatDoesNotDrawItsStoredStepsTwice() async throws {
        let h = try await opening(running: true, attached: 6, [
            event("message.start", seq: 5, sid: "otto", replayed: true),
            event("message.delta", ["text": .string(Self.note)], seq: 6, sid: "otto", replayed: true)])
        await hear(h, [event("message.delta", ["text": "All done."], seq: 7, sid: "otto")])
        #expect(h.session.messages.filter { $0.plainText.contains(Self.note) }.count == 1)
        #expect(h.session.messages.last?.plainText.hasSuffix("All done.") == true)
        #expect(h.session.lastSeq == 7)
    }

    /// Hermes attaches the chat, then takes a moment to answer. What the bot writes in between isn't stored yet.
    @Test func wordsWrittenWhileTheChatOpensShow() async throws {
        let h = try await opening(running: true, attached: 6, [
            event("message.start", seq: 5, sid: "otto", replayed: true),
            event("message.delta", ["text": .string(Self.note)], seq: 6, sid: "otto", replayed: true),
            event("message.delta", ["text": "All"], seq: 7, sid: "otto", replayed: true)])
        await hear(h, [event("message.delta", ["text": " done."], seq: 8, sid: "otto")])
        #expect(h.session.messages.filter { $0.plainText.contains(Self.note) }.count == 1)
        #expect(h.session.messages.last?.plainText.hasSuffix("All done.") == true)
    }

    @Test func aTurnThatEndedBeforeTheOneNowRunningDoesNotEndIt() async throws {
        let h = try await opening(running: true, attached: 7, [
            event("message.delta", ["text": "Good night."], seq: 4, sid: "otto", replayed: true),
            event("message.complete", ["text": "Good night.", "status": "complete", "row_id": 9], seq: 5, sid: "otto", replayed: true),
            event("message.start", seq: 6, sid: "otto", replayed: true),
            event("message.delta", ["text": .string(Self.note)], seq: 7, sid: "otto", replayed: true)])
        #expect(h.session.isRunning)
        #expect(!h.session.messages.contains { $0.plainText.contains("Good night.") })
    }

    /// The turn begun while away, read more slowly than the socket answers.
    private func storesTheRunningTurn(_ h: ChatHarness) {
        let body: JSONValue = ["session_id": .string(h.stored), "profile": "default", "messages": .array(Self.running),
                               "pagination": ["limit": 24, "offset": 0, "order": "latest", "returned": 2, "has_more": false]]
        h.client.onRest { _, _ in Thread.sleep(forTimeInterval: 0.3); return encodeJSON(body) }
    }

    /// The chat was on screen and had heard nothing yet. A turn began elsewhere while the app was away.
    @Test func aTurnBegunWhileAwayIsDrawnOnce() async throws {
        let (h, rid) = try await opened()
        #expect(h.session.lastSeq == nil)
        storesTheRunningTurn(h)
        let client = h.client
        let missed = [event("message.start", seq: 1, sid: rid, replayed: true),
                      event("message.delta", ["text": .string(Self.note)], seq: 2, sid: rid, replayed: true),
                      event("message.delta", ["text": "All"], seq: 3, sid: rid, replayed: true)]
        h.client.onCall { method, _ in
            guard method == "session.activate" else { return [:] }
            missed.forEach { client.emit($0) }
            try? await Task.sleep(for: .milliseconds(50))
            return ["session_id": .string(rid), "running": true, "replay_epoch": "chat-1", "last_sequence": 2]
        }
        await back(h)
        await hear(h, [event("message.delta", ["text": " done."], seq: 4, sid: rid)])
        #expect(h.session.messages.filter { $0.plainText.contains(Self.note) }.count == 1)
        #expect(h.session.messages.last?.plainText.hasSuffix("All done.") == true)
        #expect(h.session.isRunning)
    }

    /// Hermes let the chat go while the app was away, and it counts from 1 again when another device writes in it.
    @Test func framesOfANewCountDoNotCoverTheOldOne() async throws {
        let (h, rid) = try await opened()
        await hear(h, [event("session.title", seq: 40, sid: rid)])
        let client = h.client, live = event("message.delta", ["text": "All done."], seq: 21, epoch: "chat-2", sid: rid)
        storesTheRunningTurn(h)
        h.client.onCall { method, _ in
            switch method {
            case "session.activate":
                client.emit(live)
                try? await Task.sleep(for: .milliseconds(50))
                return ["session_id": .string(rid), "running": true, "replay_epoch": "chat-2", "last_sequence": 20]
            case "session.events.since":
                return ["events": [], "latest_seq": 21, "truncated": true, "epoch": "chat-2", "replay_epoch": "chat-2"]
            default: return [:]
            }
        }
        await back(h)
        #expect(h.session.messages.contains { $0.plainText.contains(Self.note) })
        #expect(h.session.messages.last?.plainText.hasSuffix("All done.") == true)
    }

    @Test func aReplyThatEndedJustBeforeTheChatOpenedShows() async throws {
        let h = try await opening(running: false, reply: "All done.", attached: 8, [
            event("message.delta", ["text": "All done."], seq: 7, sid: "otto", replayed: true),
            event("message.complete", ["text": "All done.", "status": "complete", "row_id": 13], seq: 8, sid: "otto", replayed: true)])
        #expect(await waitUntil { h.session.messages.contains { $0.plainText.contains("All done.") } })
        try await Task.sleep(for: .milliseconds(200))
        #expect(h.session.messages.filter { $0.plainText.contains("All done.") }.count == 1)
        #expect(!h.session.isRunning)
    }
}
