// Phase 2 proof-first performance regression suite for HQ 2 iOS Core Slice (Lane A):
// I-1, I-17, I-18, I-19, I-20, I-21, I-22, plus core I-26/I-36 (GatewaySync, BotPhotoStore, UiPreferencesSync).
// Fictional fixtures and local loopback servers only; never touches real gateways or accounts.

import CryptoKit
import Foundation
import Network
import Synchronization
import Testing
import UIKit
@testable import HermesHQNative

// MARK: - Shared Test Helpers

private actor PerfConcurrencyTracker {
    private var current = 0
    private(set) var peak = 0
    private(set) var total = 0

    func enter() {
        current += 1
        total += 1
        if current > peak { peak = current }
    }

    func exit() {
        current = max(0, current - 1)
    }

    func reset() {
        current = 0
        peak = 0
        total = 0
    }
}

/// Minimal in-process RFC 6455 loopback WebSocket server speaking OpenClaw Protocol v4
/// for deterministic testing of `OpenClawConnection` and `OpenClawGatewayClient`.
private nonisolated final class PerfOpenClawLoopbackServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "hq.perf.openclaw.loopback")
    private(set) var port: UInt16 = 0
    private let state = Mutex<State>(State())
    var onRequest: (@Sendable (_ method: String, _ params: JSONValue, _ sendReply: @escaping @Sendable (JSONValue) -> Void) -> Void)?

    private struct State {
        var connections: [NWConnection] = []
        var activeConns: [ObjectIdentifier: NWConnection] = [:]
        var methods: [String] = []
    }

    init() throws {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        listener = try NWListener(using: params, on: .any)
        let ready = DispatchSemaphore(value: 0)
        let boundPort = Mutex<UInt16>(0)
        let listenerRef = listener
        listener.stateUpdateHandler = { st in
            if case .ready = st, let p = listenerRef.port?.rawValue {
                boundPort.withLock { $0 = p }
                ready.signal()
            } else if case .failed = st {
                ready.signal()
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.accept(conn)
        }
        listener.start(queue: queue)
        ready.wait()
        let resolvedPort = boundPort.withLock { $0 }
        guard resolvedPort > 0 else { throw URLError(.cannotConnectToHost) }
        port = resolvedPort
    }

    func stop() {
        listener.cancel()
        let conns = state.withLock { s -> [NWConnection] in
            let all = s.connections
            s.connections.removeAll()
            s.activeConns.removeAll()
            return all
        }
        conns.forEach { $0.cancel() }
    }

    func broadcastEvent(name: String, payload: JSONValue, seq: Int? = nil) {
        var obj: [String: JSONValue] = [
            "type": .string("event"),
            "event": .string(name),
            "payload": payload,
        ]
        if let seq { obj["seq"] = .number(Double(seq)) }
        guard let data = try? JSONValue.object(obj).encoded() else { return }
        let frame = Self.encodeWSFrame(opcode: 0x1, payload: data)
        let conns = state.withLock { Array($0.activeConns.values) }
        for c in conns {
            c.send(content: frame, completion: .contentProcessed { _ in })
        }
    }

    private func accept(_ conn: NWConnection) {
        state.withLock { $0.connections.append(conn) }
        conn.start(queue: queue)
        readHTTPUpgrade(conn, buffer: Data())
    }

    private func readHTTPUpgrade(_ conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            guard error == nil, let data, !data.isEmpty else {
                if isComplete { conn.cancel() }
                return
            }
            var buf = buffer + data
            let sep = Data("\r\n\r\n".utf8)
            guard let range = buf.range(of: sep) else {
                self.readHTTPUpgrade(conn, buffer: buf)
                return
            }
            let head = String(decoding: buf[..<range.lowerBound], as: UTF8.self)
            buf.removeSubrange(..<range.upperBound)
            var key = ""
            for line in head.split(separator: "\r\n") {
                if line.lowercased().hasPrefix("sec-websocket-key:") {
                    key = line.dropFirst("sec-websocket-key:".count).trimmingCharacters(in: .whitespaces)
                }
            }
            let magic = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
            let accept = Data(Insecure.SHA1.hash(data: Data(magic.utf8))).base64EncodedString()
            let response = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
            let remaining = buf
            conn.send(content: Data(response.utf8), completion: .contentProcessed { [weak self] err in
                guard let self, err == nil else { conn.cancel(); return }
                self.state.withLock { $0.activeConns[ObjectIdentifier(conn)] = conn }
                let challenge: JSONValue = [
                    "type": "event",
                    "event": "connect.challenge",
                    "payload": ["nonce": "demo-nonce-1", "ts": .number(Double(Int64(Date().timeIntervalSince1970 * 1000)))],
                ]
                if let cData = try? challenge.encoded() {
                    conn.send(content: Self.encodeWSFrame(opcode: 0x1, payload: cData), completion: .contentProcessed { _ in })
                }
                self.readWS(conn, buffer: remaining)
            })
        }
    }

    private func readWS(_ conn: NWConnection, buffer: Data) {
        var buf = buffer
        while let (opcode, payload, consumed) = Self.decodeWSFrame(buf) {
            buf.removeFirst(consumed)
            if opcode == 0x8 {
                conn.cancel()
                return
            } else if opcode == 0x9 {
                conn.send(content: Self.encodeWSFrame(opcode: 0xA, payload: payload), completion: .contentProcessed { _ in })
            } else if opcode == 0x1 || opcode == 0x2 {
                handleMessage(conn, data: payload)
            }
        }
        let remaining = buf
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            guard error == nil, let data, !data.isEmpty else {
                if isComplete || error != nil {
                    _ = self.state.withLock { $0.activeConns.removeValue(forKey: ObjectIdentifier(conn)) }
                    conn.cancel()
                }
                return
            }
            self.readWS(conn, buffer: remaining + data)
        }
    }

    private func handleMessage(_ conn: NWConnection, data: Data) {
        guard let root = try? JSONValue.parseFast(data),
              root["type"]?.string == "req",
              let id = root["id"]?.string,
              let method = root["method"]?.string else { return }
        let params = root["params"] ?? .object([:])
        state.withLock { $0.methods.append(method) }
        if method == "connect" {
            let hello: JSONValue = [
                "type": "res",
                "id": .string(id),
                "ok": true,
                "payload": [
                    "type": "hello-ok",
                    "protocol": 4,
                    "server": ["version": "2026.10.2", "connId": "conn-perf-1"],
                    "features": ["methods": ["sessions.usage", "usage.cost", "status"], "events": ["chat", "agent"]],
                    "auth": ["role": "operator", "scopes": ["operator.admin", "operator.read", "operator.write"]],
                ],
            ]
            if let out = try? hello.encoded() {
                conn.send(content: Self.encodeWSFrame(opcode: 0x1, payload: out), completion: .contentProcessed { _ in })
            }
            return
        }
        let sendReply: @Sendable (JSONValue) -> Void = { payload in
            let res: JSONValue = ["type": "res", "id": .string(id), "ok": true, "payload": payload]
            if let out = try? res.encoded() {
                conn.send(content: Self.encodeWSFrame(opcode: 0x1, payload: out), completion: .contentProcessed { _ in })
            }
        }
        if let onRequest {
            onRequest(method, params, sendReply)
        } else {
            sendReply(.object(["ok": true]))
        }
    }

    private static func encodeWSFrame(opcode: UInt8, payload: Data) -> Data {
        var out = Data()
        out.append(0x80 | opcode)
        let len = payload.count
        if len < 126 {
            out.append(UInt8(len))
        } else if len < 65536 {
            out.append(126)
            out.append(UInt8((len >> 8) & 0xFF))
            out.append(UInt8(len & 0xFF))
        } else {
            out.append(127)
            for shift in stride(from: 56, through: 0, by: -8) {
                out.append(UInt8((len >> shift) & 0xFF))
            }
        }
        out.append(payload)
        return out
    }

    private static func decodeWSFrame(_ data: Data) -> (UInt8, Data, Int)? {
        guard data.count >= 2 else { return nil }
        let b0 = data[data.startIndex]
        let b1 = data[data.startIndex + 1]
        let opcode = b0 & 0x0F
        let masked = (b1 & 0x80) != 0
        var length = Int(b1 & 0x7F)
        var offset = 2
        if length == 126 {
            guard data.count >= offset + 2 else { return nil }
            length = (Int(data[data.startIndex + offset]) << 8) | Int(data[data.startIndex + offset + 1])
            offset += 2
        } else if length == 127 {
            guard data.count >= offset + 8 else { return nil }
            length = 0
            for i in 0..<8 { length = (length << 8) | Int(data[data.startIndex + offset + i]) }
            offset += 8
        }
        let maskLen = masked ? 4 : 0
        guard data.count >= offset + maskLen + length else { return nil }
        var payload = Data(data[(data.startIndex + offset + maskLen)..<(data.startIndex + offset + maskLen + length)])
        if masked {
            let maskStart = data.startIndex + offset
            for i in 0..<payload.count {
                payload[i] ^= data[maskStart + (i % 4)]
            }
        }
        return (opcode, payload, offset + maskLen + length)
    }
}

/// GatewayClient fake that observes exact predicate admissions in `events(where:)`.
private nonisolated final class DeltaCountingClient: GatewayClient, Sendable {
    let account: GatewayAccount
    private let state = Mutex<State>(State())

    private struct State: Sendable {
        var filteredStreams: [UUID: (predicate: @Sendable (GatewayEvent) -> Bool, continuation: AsyncStream<GatewayEvent>.Continuation)] = [:]
        var admittedDeltaCount = 0
        var totalDeltaCount = 0
        var shutDown = false
    }

    init(account: GatewayAccount) {
        self.account = account
    }

    var connectionState: ConnectionState { .ready }
    var isShutDown: Bool { state.withLock { $0.shutDown } }
    var latestReady: JSONValue? { ["heartbeat": true, "change_events": true] }
    var admittedDeltas: Int { state.withLock { $0.admittedDeltaCount } }
    var totalDeltas: Int { state.withLock { $0.totalDeltaCount } }

    func emit(_ event: GatewayEvent) {
        let targets = state.withLock { s -> [AsyncStream<GatewayEvent>.Continuation] in
            if event.type == "message.delta" { s.totalDeltaCount += 1 }
            var out: [AsyncStream<GatewayEvent>.Continuation] = []
            for entry in s.filteredStreams.values {
                if entry.predicate(event) {
                    if event.type == "message.delta" { s.admittedDeltaCount += 1 }
                    out.append(entry.continuation)
                }
            }
            return out
        }
        for c in targets { c.yield(event) }
    }

    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        Data(#"{"recents":{"sessions":[]},"cron":{"sessions":[]},"messaging":{"sessions":[]}}"#.utf8)
    }

    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
        if method == "profiles.list" { return ["profiles": [["name": "default", "display_name": "Hermes"]]] }
        if method == "session.active_list" { return ["sessions": []] }
        return [:]
    }

    func events() -> AsyncStream<GatewayEvent> { events(where: { _ in true }) }

    func events(where predicate: @escaping @Sendable (GatewayEvent) -> Bool) -> AsyncStream<GatewayEvent> {
        let id = UUID()
        return AsyncStream { continuation in
            state.withLock { $0.filteredStreams[id] = (predicate, continuation) }
            continuation.onTermination = { [weak self] _ in
                _ = self?.state.withLock { $0.filteredStreams.removeValue(forKey: id) }
            }
        }
    }

    func connectionStates() -> AsyncStream<ConnectionState> {
        AsyncStream { c in c.yield(.ready); c.finish() }
    }

    func appDidBecomeActive() {}
    func appDidEnterBackground() {}
    func reconnectNow() {}
    func shutdown() {
        let all = state.withLock { s -> [AsyncStream<GatewayEvent>.Continuation] in
            s.shutDown = true
            let list = s.filteredStreams.values.map(\.continuation)
            s.filteredStreams.removeAll()
            return list
        }
        all.forEach { $0.finish() }
    }
}

/// Counting `UiPreferencesChannel` for verifying `UiPreferencesSync` occlusion & power-saving polls.
private nonisolated final class CountingLocalPrefsChannel: UiPreferencesChannel, @unchecked Sendable {
    let channelId = "local-file"
    private let stats = Mutex(0)
    var statCount: Int { stats.withLock { $0 } }
    func resetStats() { stats.withLock { $0 = 0 } }
    func read() async throws -> UiPreferencesSnapshot {
        UiPreferencesSnapshot(exists: true, generation: "g1", revision: 1, values: [:])
    }
    func patch(values: [String: String?], seed: Bool) async throws -> UiPreferencesSnapshot {
        UiPreferencesSnapshot(exists: true, generation: "g1", revision: 1, values: [:])
    }
    func quickStat() async -> UiPreferencesFileStore.FileStat? {
        stats.withLock { $0 += 1 }
        return UiPreferencesFileStore.FileStat(mtime: 1000, size: 64)
    }
}

/// Thin wrapper over `FakeOpenClawNativeClient` that also lets tests emit raw `GatewayEvent`s
/// (such as `"chat"`/`"agent"` streaming deltas watched by `OpenClawWorkspaceStore`).
private nonisolated final class PerfOpenClawEventProxy: OpenClawNativeRPC, Sendable {
    let inner: FakeOpenClawNativeClient
    private let extraEvents = Broadcast<GatewayEvent>()

    init(_ inner: FakeOpenClawNativeClient) { self.inner = inner }
    var account: GatewayAccount { inner.account }
    var capabilities: GatewayCapabilities { inner.capabilities }
    var connectionState: ConnectionState { inner.connectionState }
    var latestReady: JSONValue? { inner.latestReady }
    var openClawHandshake: OpenClawHandshakeInfo { inner.openClawHandshake }

    func emitGatewayEvent(_ event: GatewayEvent) { extraEvents.yield(event) }

    func openClawRequest(_ method: String, params: JSONValue, timeout: Duration, requestId: String?) async throws -> JSONValue {
        try await inner.openClawRequest(method, params: params, timeout: timeout, requestId: requestId)
    }
    func handshakeUpdates() -> AsyncStream<OpenClawHandshakeInfo> { inner.handshakeUpdates() }
    func openClawEvents(matching names: Set<String>) -> AsyncStream<OpenClawServerEvent> { inner.openClawEvents(matching: names) }
    func terminalDataStream() -> AsyncStream<OpenClawTerminalDataChunk> { inner.terminalDataStream() }
    func openClawRecentEvents() -> [JSONValue] { inner.openClawRecentEvents() }
    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        try await inner.rest(method, path, query: query, body: body)
    }
    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
        try await inner.call(method, params, timeout: timeout)
    }
    func events() -> AsyncStream<GatewayEvent> { extraEvents.subscribe() }
    func events(matching types: Set<String>) -> AsyncStream<GatewayEvent> { extraEvents.subscribe(where: { types.contains($0.type) }) }
    func events(where predicate: @escaping @Sendable (GatewayEvent) -> Bool) -> AsyncStream<GatewayEvent> { extraEvents.subscribe(where: predicate) }
    func connectionStates() -> AsyncStream<ConnectionState> { inner.connectionStates() }
    func appDidBecomeActive() { inner.appDidBecomeActive() }
    func appDidEnterBackground() { inner.appDidEnterBackground() }
    func holdThroughBackground(_ on: Bool) { inner.holdThroughBackground(on) }
    func shutdown() { extraEvents.finish(); inner.shutdown() }
}

// MARK: - PerfIosCoreTests

@Suite(.serialized)
@MainActor
struct PerfIosCoreTests {

    // MARK: I-1 (P0) — UnreadHistory, SessionStore+UnreadContent & /sessions/unread

    @Test func i1_unreadHistoryBoundedEarlyExitAndStampKey() async throws {
        let t0 = 1_791_000_000.0
        // 2,000 messages; lastReadAt is 5 messages from the newest.
        let totalMessages = 2000
        let newestFirst: [JSONValue] = (1...totalMessages).reversed().map { id in
            ["id": .number(Double(id)),
             "role": id % 2 == 0 ? "assistant" : "user",
             "content": .string("Demo message \(id)"),
             "timestamp": .number(t0 + Double(id))]
        }
        let msgCalls = Mutex(0)
        let client = BotsFakeGatewayClient()
        let titleBox = BotsTestBox("Original title")
        client.onREST { _, path, query, _ in
            if path.hasSuffix("/messages") {
                msgCalls.withLock { $0 += 1 }
                let offset = Int(query.first { $0.name == "offset" }?.value ?? "0") ?? 0
                let limit = Int(query.first { $0.name == "limit" }?.value ?? "200") ?? 200
                let slice = Array(newestFirst.dropFirst(offset).prefix(limit))
                return try JSONValue.object(["messages": .array(slice)]).encoded()
            }
            let row: JSONValue = [
                "id": "chat-long", "profile": "herald", "title": .string(titleBox.value), "source": "desktop",
                "last_active": .number(t0 + Double(totalMessages)),
                "last_read_at": .number(t0 + Double(totalMessages - 5)),
                "unread": true, "message_count": .number(Double(totalMessages)),
            ]
            return try JSONValue.object(["recents": ["sessions": [row]], "cron": ["sessions": []], "messaging": ["sessions": []]]).encoded()
        }
        var timing = SessionStoreTiming.fast
        timing.readsLatest = true
        let store = SessionStore(client: client, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: timing)
        defer { store.stop(); RosterDiskWriter.shared.flush() }

        #expect(await BotsTest.waitUntil(.seconds(4)) { !store.unreadContent.isEmpty })
        let callsFirstPass = msgCalls.withLock { $0 }
        // BEFORE on main: 1 preview fetch (limit=1) + 11 UnreadHistory pages (2,000 rows) = 12 /messages calls despite since being 5 messages back.
        // AFTER: 1 preview fetch (limit=1) + early-exit on page 1 (limit=100) = 2 /messages calls (<= 2).
        #expect(callsFirstPass <= 2, "expected early-exit on page 1 (<= 2 incl. preview), got \(callsFirstPass) /messages calls")
        #expect(store.sessions.first?.unread == true)

        // Mutate ONLY title (stamp (lastActive, messageCount, lastReadAt, seen) is unchanged).
        titleBox.value = "Renamed title"
        store.applyTitle(id: "chat-long", title: "Renamed title")
        try? await Task.sleep(for: .milliseconds(250))
        let callsAfterRename = msgCalls.withLock { $0 }
        // BEFORE on main: result.row == row fails -> re-downloads all 10 pages (total 20 calls).
        // AFTER: stamp matches -> 0 extra calls.
        #expect(callsAfterRename == callsFirstPass, "title-only change re-fetched history: \(callsAfterRename - callsFirstPass) extra calls")

        // Direct UnreadHistory.read without since on 2,000 messages must still cap at <= 3 pages (<= 300 rows).
        msgCalls.withLock { $0 = 0 }
        let direct = await UnreadHistory.read(client: client, session: "chat-long", profile: "herald")
        let directPages = msgCalls.withLock { $0 }
        #expect(directPages <= 3, "UnreadHistory.read fetched \(directPages) pages (expected <= 3)")
        #expect((direct?.count ?? 0) <= 300, "UnreadHistory.read fetched \(direct?.count ?? 0) rows (expected <= 300)")

        // Invariant: explicit Mark as Unread (lastReadAt == 0) stays unread with 0 history reads.
        msgCalls.withLock { $0 = 0 }
        var markedRow = SidebarSessionRow(id: "marked-1", profile: "herald", title: "Marked", source: "desktop",
                                          lastActive: t0 + 10, messageCount: 2, unread: true)
        markedRow.lastReadAt = 0
        #expect(store.contentUnread(markedRow, candidate: true) == true)
        try? await Task.sleep(for: .milliseconds(100))
        #expect(msgCalls.withLock { $0 } == 0)
    }

    @Test func i1_unreadContentGatesBackgroundSecondaryArchivedCoalescesAndCapsLRU() async throws {
        let t0 = 1_791_000_000.0
        let msgCalls = Mutex(0)
        let client = BotsFakeGatewayClient()
        let rowsJSON: [JSONValue] = (0..<8).map { i in
            ["id": .string("u-\(i)"), "profile": "herald", "title": .string("Chat \(i)"), "source": "desktop",
             "last_active": .number(t0 + 20 + Double(i)), "last_read_at": .number(t0), "unread": true, "message_count": 3]
        }
        let archivedJSON: [JSONValue] = (0..<3).map { i in
            ["id": .string("arch-\(i)"), "profile": "herald", "title": .string("Archived \(i)"), "source": "desktop",
             "last_active": .number(t0 + 10 + Double(i)), "last_read_at": .number(t0), "unread": true, "archived": true, "message_count": 3]
        }
        let sampleMessages: [JSONValue] = [
            ["id": 3, "role": "assistant", "content": "Hello owner!", "timestamp": .number(t0 + 20)],
            ["id": 2, "role": "assistant", "content": "Earlier", "timestamp": .number(t0 - 10)],
        ]
        client.onREST { _, path, query, _ in
            if path.hasSuffix("/messages") {
                msgCalls.withLock { $0 += 1 }
                try? await Task.sleep(for: .milliseconds(10))
                return try JSONValue.object(["messages": .array(sampleMessages)]).encoded()
            }
            if query.contains(URLQueryItem(name: "archived", value: "only")) {
                return try JSONValue.object(["sessions": .array(archivedJSON)]).encoded()
            }
            return try JSONValue.object(["recents": ["sessions": .array(rowsJSON)], "cron": ["sessions": []], "messaging": ["sessions": []]]).encoded()
        }

        // 1. Backgrounded / latestPause (secondary gateway): 0 unread-content fetches.
        var timing = SessionStoreTiming.fast
        timing.readsLatest = true
        let bgStore = SessionStore(client: client, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: timing, autoStart: false)
        defer { bgStore.stop(); RosterDiskWriter.shared.flush() }
        bgStore.setListVisible(true, previews: false) // latestPause = true (secondary gateway mode)
        bgStore.appDidEnterBackground()               // appActive = false
        bgStore.start()
        #expect(await BotsTest.waitUntil(.seconds(3)) { bgStore.loadState == .ready })
        try? await Task.sleep(for: .milliseconds(250))
        let bgCalls = msgCalls.withLock { $0 }
        #expect(bgCalls == 0, "background/paused store fired \(bgCalls) unread-content fetches")

        // 2. Archived rows must NOT trigger unread-content fetches, and foreground completions must coalesce rebuilds.
        msgCalls.withLock { $0 = 0 }
        let fgStore = SessionStore(client: client, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: timing, autoStart: false)
        defer { fgStore.stop() }
        var changeCount = 0
        var counting = false
        fgStore.onChange = { if counting { changeCount += 1 } }
        fgStore.start()
        #expect(await BotsTest.waitUntil(.seconds(3)) { fgStore.loadState == .ready })
        counting = true
        #expect(await BotsTest.waitUntil(.seconds(4)) { fgStore.unreadContent.count >= 8 })
        try? await Task.sleep(for: .milliseconds(200))
        counting = false
        // BEFORE on main: 8 separate rebuild()/onChange cascades (1 per completed read).
        // AFTER: coalesced into <= 3 rebuilds across waves.
        #expect(changeCount <= 4, "expected coalesced rebuilds (<= 4), got \(changeCount) onChange calls for 8 rows")

        // Load archived unread rows: must trigger 0 extra /messages calls.
        let callsBeforeArchived = msgCalls.withLock { $0 }
        _ = await fgStore.loadArchived()
        try? await Task.sleep(for: .milliseconds(200))
        let archivedCalls = msgCalls.withLock { $0 } - callsBeforeArchived
        #expect(archivedCalls == 0, "archived rows triggered \(archivedCalls) unread-content fetches")

        // 3. LRU cap <= 256: feed 280 unread rows.
        let manyRows: [JSONValue] = (0..<280).map { i in
            ["id": .string("lru-\(i)"), "profile": "herald", "title": .string("LRU \(i)"), "source": "desktop",
             "last_active": .number(t0 + 100 + Double(i)), "last_read_at": .number(t0), "unread": true, "message_count": 3]
        }
        let fastClient = BotsFakeGatewayClient()
        fastClient.onREST { _, path, _, _ in
            if path.hasSuffix("/messages") {
                return try JSONValue.object(["messages": .array(sampleMessages)]).encoded()
            }
            return try JSONValue.object(["recents": ["sessions": .array(manyRows)], "cron": ["sessions": []], "messaging": ["sessions": []]]).encoded()
        }
        let lruStore = SessionStore(client: fastClient, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: timing)
        defer { lruStore.stop() }
        // Trigger classification across all 280 rows by draining in waves.
        #expect(await BotsTest.waitUntil(.seconds(6)) {
            _ = lruStore.anyUnread
            return lruStore.unreadContentReads.isEmpty && lruStore.sessions.filter(\.unread).count >= 256
        })
        #expect(lruStore.unreadContent.count <= 256, "unreadContent grew to \(lruStore.unreadContent.count) (expected <= 256)")
    }

    @Test func i1_unreadMembershipSkipsOnProbeSkippedAndCapsPages() async throws {
        let unreadCalls = Mutex(0)
        let unreadTotal = BotsTestBox(1)
        let client = BotsFakeGatewayClient()
        let rUnread: JSONValue = ["id": "r-unread", "profile": "ivy", "source": "desktop", "title": "Loaded Unread",
                                  "last_active": 490, "message_count": 2, "unread": true, "last_read_at": 100]
        client.onREST { _, path, query, _ in
            if path.hasSuffix("/status") { return try JSONValue.object(["sessionUnread": true]).encoded() }
            if path.hasSuffix("/sessions/unread") {
                unreadCalls.withLock { $0 += 1 }
                let offset = Int(query.first { $0.name == "offset" }?.value ?? "0") ?? 0
                let total = unreadTotal.value
                let count = min(200, max(0, total - offset))
                let rows: [JSONValue]
                if total == 1 && offset == 0 {
                    rows = [rUnread]
                } else {
                    rows = (offset..<(offset + count)).map { i in
                        ["id": .string("old-\(i)"), "profile": "ivy", "source": "desktop", "title": .string("Old \(i)"),
                         "last_active": 100, "message_count": 2, "unread": true, "last_read_at": 0]
                    }
                }
                return try JSONValue.object(["count": .number(Double(total)), "sessions": .array(rows),
                                             "has_more": .bool(offset + count < total)]).encoded()
            }
            let recent: JSONValue = ["id": "r-1", "profile": "ivy", "source": "desktop", "title": "Recent 1",
                                     "last_active": 500, "message_count": 2, "unread": false, "last_read_at": 500]
            return try JSONValue.object(["recents": ["sessions": [recent, rUnread]], "cron": ["sessions": []], "messaging": ["sessions": []]]).encoded()
        }
        var timing = SessionStoreTiming.fast
        timing.readsLatest = false
        timing.readsUnreadMembership = true
        let store = SessionStore(client: client, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: timing)
        defer { store.stop(); RosterDiskWriter.shared.flush() }

        #expect(await BotsTest.waitUntil(.seconds(3)) { store.loadState == .ready && unreadCalls.withLock { $0 } >= 1 })
        #expect(store.recents.first(where: { $0.id == "r-unread" })?.unread == true)
        let afterLaunch = unreadCalls.withLock { $0 }

        // 3 reconnects with unchanged sidebar fingerprint ("probe skipped").
        for _ in 0..<3 {
            await store.refreshAfterReconnect().value
        }
        #expect(store.probeStats.skipped >= 3)
        let afterSkippedProbes = unreadCalls.withLock { $0 }
        // BEFORE on main: calls /sessions/unread on every probe-skipped reconnect (+3 calls).
        // AFTER: skips requestMembership() on "probe skipped" while membership is fresh.
        #expect(afterSkippedProbes == afterLaunch,
                "probe skipped still fired \(afterSkippedProbes - afterLaunch) /sessions/unread calls")

        // Cap /sessions/unread pagination at maxPages = 10 (stub has 20 pages = 4,000 rows),
        // AND preserve unread=true on loaded recents absent from the truncated 10-page scan.
        unreadTotal.value = 4000
        unreadCalls.withLock { $0 = 0 }
        await store.refreshUnreadMembership()
        let pagesFetched = unreadCalls.withLock { $0 }
        #expect(pagesFetched <= 10, "/sessions/unread fetched \(pagesFetched) pages (expected <= 10)")
        #expect(store.recents.first(where: { $0.id == "r-unread" })?.unread == true,
                "truncated /sessions/unread scan cleared unread on loaded recent beyond page 10")
    }

    // MARK: I-17 (P1) — SessionProjects cache invalidation, singleflight, ownFolder & exportJSON

    @Test func i17_sessionProjectsInvalidationSingleflightOwnFolderAndExportOffMain() async throws {
        let treeCalls = Mutex(0)
        let client = BotsFakeGatewayClient()
        let probeRow: JSONValue = ["id": "s1", "profile": "bot-1", "source": "desktop", "title": "Chat 1",
                                   "last_active": 100, "message_count": 2, "unread": false]
        client.onREST { _, path, _, _ in
            if path == "/api/config" {
                try? await Task.sleep(for: .milliseconds(90))
                return try JSONValue.object(["terminal": ["cwd": "/workspace/bot1"]]).encoded()
            }
            if path.hasPrefix("/api/sessions/bot-chat-1") {
                try? await Task.sleep(for: .milliseconds(90))
                return try JSONValue.object(["id": "bot-chat-1", "cwd": "/workspace/bot1-chat"]).encoded()
            }
            if path.hasSuffix("/messages") {
                let pad = String(repeating: "x", count: 400)
                let rows: [JSONValue] = (0..<2500).map { i -> JSONValue in
                    let role: JSONValue = i % 2 == 0 ? .string("user") : .string("assistant")
                    let content: JSONValue = .string("Payload \(i) " + pad)
                    return .object([
                        "id": .number(Double(i + 1)),
                        "role": role,
                        "content": content,
                        "timestamp": .number(1_791_000_000 + Double(i)),
                    ])
                }
                return try JSONValue.object(["messages": .array(rows)]).encoded()
            }
            return try JSONValue.object(["recents": ["sessions": [probeRow]], "cron": ["sessions": []], "messaging": ["sessions": []]]).encoded()
        }
        client.on("projects.tree") { _ in
            treeCalls.withLock { $0 += 1 }
            try? await Task.sleep(for: .milliseconds(80))
            return ["projects": [["id": "p1", "name": "Demo", "primary_path": "/work/demo"]]]
        }

        let store = SessionStore(client: client, account: .botsTestAccount, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
        defer { store.stop(); RosterDiskWriter.shared.flush() }
        store.botChatId = { _ in "bot-chat-1" }
        #expect(await BotsTest.waitUntil(.seconds(3)) { store.loadState == .ready })

        // 1. Legacy empty sessions.changed {} must NOT wipe projectsReadAt for all 5 profiles.
        for i in 1...5 { store.projectsReadAt["bot-\(i)"] = .now }
        store.handleSessionsChanged(.object([:]))
        #expect(store.projectsReadAt.count == 5, "legacy empty sessions.changed wiped \(5 - store.projectsReadAt.count)/5 profiles")

        // Scoped delta invalidates ONLY affected profile.
        store.handleSessionsChanged(["changes": [["profile": "bot-2", "seq": 1, "tree_changed": true]], "broadcast_id": "bc-scoped-1"])
        #expect(store.projectsReadAt["bot-2"] == nil && store.projectsReadAt.count == 4)

        // 2. handleProjectsChanged directly triggers projects.tree even when sidebar probe matches.
        treeCalls.withLock { $0 = 0 }
        store.projectsByProfile["bot-1"] = [SessionProject(id: "p1", label: "Demo", root: "/work/demo", paths: ["/work/demo"])]
        store.projectsReadAt["bot-1"] = .now
        store.handleProjectsChanged(["profiles": ["bot-1"], "broadcast_id": "pbc-direct-1"])
        #expect(await BotsTest.waitUntil(.seconds(2)) { treeCalls.withLock { $0 } >= 1 },
                "handleProjectsChanged never ran projects.tree when sidebar probe skipped")

        // 3. Per-profile singleflight: 5 concurrent projects(for:refresh:true) -> 1 RPC.
        treeCalls.withLock { $0 = 0 }
        await withChildTasks(of: Void.self) { group in
            for _ in 0..<5 {
                group.addTask { _ = try? await store.projects(for: "bot-3", refresh: true) }
            }
        }
        let singleflightCount = treeCalls.withLock { $0 }
        #expect(singleflightCount == 1, "5 concurrent projects(for:) fired \(singleflightCount) RPCs (expected 1)")

        // 4. learnBotFolder runs config + botChat GET in parallel (~90ms instead of ~180ms).
        let folderStart = ContinuousClock.now
        await store.learnBotFolder("bot-4")
        let folderMs = Int((ContinuousClock.now - folderStart) / .milliseconds(1))
        #expect(folderMs < 150, "learnBotFolder took \(folderMs) ms (expected parallel < 150 ms vs ~180 ms sequential)")

        // 5. exportJSON encodes off @MainActor (main-thread heartbeat is not stalled during pretty-printed encode).
        let summary = try #require(store.sessions.first)
        let maxGapMs = Mutex(0)
        let probeStop = Mutex(false)
        let heartbeat = Task.detached(priority: .userInitiated) {
            while !probeStop.withLock({ $0 }) {
                let sent = ContinuousClock.now
                await MainActor.run {
                    let gap = Int((ContinuousClock.now - sent) / .milliseconds(1))
                    maxGapMs.withLock { if gap > $0 { $0 = gap } }
                }
                try? await Task.sleep(for: .milliseconds(5))
            }
        }
        let exported = try await store.exportJSON(summary)
        probeStop.withLock { $0 = true }
        await heartbeat.value
        #expect(exported.count > 100_000)
        let stallMs = maxGapMs.withLock { $0 }
        #expect(stallMs < 40, "exportJSON stalled @MainActor for \(stallMs) ms (expected < 40 ms off-main)")
    }

    // MARK: I-18 (P1) — OpenClawWorkspaceStore & openClawCronJobs / ClawSessionsFootModel

    @Test func i18_openClawWorkspaceStoreDeltasSingleflightAndCronCap() async throws {
        let baseClient = FakeOpenClawNativeClient()
        let client = PerfOpenClawEventProxy(baseClient)
        let refreshTracker = PerfConcurrencyTracker()
        let listCalls = Mutex(0)
        let cronPages = Mutex(0)
        let cronIncludeDisabled = Mutex<[Bool]>([])

        baseClient.on("agents.list") { _, _ in
            await refreshTracker.enter()
            try? await Task.sleep(for: .milliseconds(120))
            await refreshTracker.exit()
            return ["defaultId": "main", "mainKey": "main", "agents": [["id": "main", "name": "Main"]]]
        }
        baseClient.on("sessions.list") { _, _ in
            listCalls.withLock { $0 += 1 }
            try? await Task.sleep(for: .milliseconds(120))
            return ["sessions": [["key": "agent:main:main", "title": "Home", "updatedAt": 1_791_000_000_000]]]
        }
        baseClient.on("sessions.groups.list") { _, _ in ["groups": []] }
        baseClient.on("cron.list") { params, _ in
            cronPages.withLock { $0 += 1 }
            if let inc = params["includeDisabled"]?.bool { cronIncludeDisabled.withLock { $0.append(inc) } }
            let offset = params["offset"]?.int ?? 0
            let limit = params["limit"]?.int ?? 200
            let total = 25 * 200
            let count = min(limit, max(0, total - offset))
            let jobs: [JSONValue] = (offset..<(offset + count)).map { i in
                ["id": .string("job-\(i)"), "name": .string("Job \(i)"), "enabled": true,
                 "state": ["nextRunAtMs": .number((Date().timeIntervalSince1970 + Double(i + 60)) * 1000)]]
            }
            return ["jobs": .array(jobs), "hasMore": .bool(offset + count < total), "nextOffset": .number(Double(offset + count)), "total": .number(Double(total))]
        }

        let store = OpenClawWorkspaceStore(client: client, account: client.account, defaults: UserDefaults(suiteName: "hq.perf.ocws.\(UUID().uuidString)")!)
        defer { store.stop(); client.shutdown() }
        store.start()
        #expect(await BotsTest.waitUntil(.seconds(3)) { store.hasLoadedOnce })

        // 1. Streaming "chat" deltas must NOT trigger 900ms 3-RPC refreshes.
        let callsAfterInit = listCalls.withLock { $0 }
        for i in 0..<10 {
            client.emitGatewayEvent(GatewayEvent(type: "chat", sessionId: "agent:main:main", seq: i + 1,
                                                 payload: ["state": "delta", "sessionKey": "agent:main:main", "deltaText": .string("tok-\(i)")]))
        }
        try? await Task.sleep(for: .milliseconds(1150))
        let callsAfterDeltas = listCalls.withLock { $0 }
        #expect(callsAfterDeltas == callsAfterInit, "streaming chat deltas triggered \(callsAfterDeltas - callsAfterInit) refreshes")

        // 2. Concurrent refresh() calls must singleflight (peak concurrency == 1).
        await refreshTracker.reset()
        await withChildTasks(of: Void.self) { group in
            for _ in 0..<4 {
                group.addTask { await store.refresh(silent: true) }
            }
        }
        let peakRefresh = await refreshTracker.peak
        #expect(peakRefresh == 1, "concurrent refresh() overlapped with peakConcurrency=\(peakRefresh)")

        // 3. openClawCronJobs must cap pagination at maxPages = 10 (stub has 25 pages).
        cronPages.withLock { $0 = 0 }
        _ = try await client.openClawCronJobs(timeout: .seconds(5))
        let allPages = cronPages.withLock { $0 }
        #expect(allPages <= 10, "openClawCronJobs fetched \(allPages) pages (expected <= 10)")

        // 4. ClawSessionsFootModel uses bounded includeDisabled: false path (<= 2 pages).
        cronPages.withLock { $0 = 0 }
        cronIncludeDisabled.withLock { $0.removeAll() }
        let foot = ClawSessionsFootModel()
        foot.refresh(client)
        #expect(await BotsTest.waitUntil(.seconds(3)) { foot.loaded })
        let footPages = cronPages.withLock { $0 }
        let footDisabledFlags = cronIncludeDisabled.withLock { $0 }
        #expect(footPages <= 2, "ClawSessionsFootModel fetched \(footPages) cron pages (expected <= 2)")
        #expect(footDisabledFlags.allSatisfy { $0 == false }, "ClawSessionsFootModel sent includeDisabled=true")
    }

    // MARK: I-19 (P1) — OpenClawConnection & OpenClawGatewayClient

    @Test func i19_openClawConnectionCancelHoldPauseParallelUsageAndBoundedMaps() async throws {
        // 1. Cancelling waitForReady must return immediately instead of hanging until timeout.
        let idleCreds = OpenClawCredentials(token: "demo", devicePrivateKey: OpenClawDeviceIdentity.generatePrivateKey(), clientId: "openclaw-ios")
        let offlineConn = OpenClawConnection(
            base: URL(string: "http://127.0.0.1:1")!,
            credentials: idleCreds,
            callbacks: .init(onReady: { _ in }, onEvent: { _, _, _ in }, onState: { _ in }, onFailure: { _ in }, onRetryDue: { _ in }, onDeviceToken: { _ in })
        )
        defer { Task { await offlineConn.shutdown() } }
        let reqTask = Task { try await offlineConn.request("status", params: [:], timeout: .seconds(2)) }
        try? await Task.sleep(for: .milliseconds(50))
        let cancelAt = ContinuousClock.now
        reqTask.cancel()
        _ = await reqTask.result
        let cancelMs = Int((ContinuousClock.now - cancelAt) / .milliseconds(1))
        #expect(cancelMs < 400, "cancelled waitForReady hung for \(cancelMs) ms (expected < 400 ms)")

        // 2. setHoldBackground(false) while already backgrounded must schedule pause.
        let server = try PerfOpenClawLoopbackServer()
        defer { server.stop() }
        let usageTracker = PerfConcurrencyTracker()
        server.onRequest = { method, _, sendReply in
            if method == "sessions.usage" || method == "usage.cost" {
                Task.detached {
                    await usageTracker.enter()
                    try? await Task.sleep(for: .milliseconds(120))
                    await usageTracker.exit()
                    if method == "sessions.usage" {
                        sendReply(["sessions": [], "totals": ["input": 0, "output": 0, "totalTokens": 0, "totalCost": 0]])
                    } else {
                        sendReply(["daily": [], "totals": ["totalCost": 0]])
                    }
                }
            } else {
                sendReply(["ok": true])
            }
        }

        let lastState = Locked<ConnectionState>(.connecting)
        let holdTiming = OpenClawConnection.Timing(handshakeTimeout: .seconds(5), pingInterval: .seconds(30),
                                                   maxReconnectSeconds: 2, baseReconnectSeconds: 0.2, backgroundGrace: 0.12)
        let conn = OpenClawConnection(
            base: URL(string: "http://127.0.0.1:\(server.port)")!,
            credentials: idleCreds,
            timing: holdTiming,
            callbacks: .init(onReady: { _ in }, onEvent: { _, _, _ in }, onState: { lastState.set($0) },
                             onFailure: { _ in }, onRetryDue: { _ in }, onDeviceToken: { _ in })
        )
        defer { Task { await conn.shutdown() } }
        await conn.start()
        #expect(await BotsTest.waitUntil(.seconds(3)) { lastState.value == .ready })
        await conn.setHoldBackground(true)
        await conn.enteredBackground()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(lastState.value == .ready)
        await conn.setHoldBackground(false)
        let paused = await BotsTest.waitUntil(.seconds(1)) {
            if case .offline(let reason) = lastState.value { return reason == GatewayFailure.paused.code }
            return false
        }
        #expect(paused, "setHoldBackground(false) while backgrounded failed to pause socket (state=\(lastState.value))")

        // 3. OpenClawGatewayClient: parallel sessions.usage + usage.cost AND LRU-bounded seqBySession (<= 256).
        let vault = AccountVault(service: "hqn.tests.perf.oc.\(UUID().uuidString)", signedOutKey: "hqn.tests.perf.oc.so.\(UUID().uuidString)")
        defer { vault.removeAll() }
        var stored = StoredAccount(url: "http://127.0.0.1:\(server.port)", username: "qa", cookies: nil, label: "Perf OC", engine: .openclaw)
        stored.openclaw = idleCreds
        let ocClient = OpenClawGatewayClient(stored: stored, vault: vault, timing: holdTiming)
        defer { ocClient.shutdown() }
        #expect(await BotsTest.waitUntil(.seconds(3)) { ocClient.connectionState == .ready })

        await usageTracker.reset()
        let usageStart = ContinuousClock.now
        _ = try await ocClient.rest("GET", "/api/analytics/usage", query: [URLQueryItem(name: "days", value: "7")], body: nil)
        let usageMs = Int((ContinuousClock.now - usageStart) / .milliseconds(1))
        let peakUsage = await usageTracker.peak
        #expect(peakUsage == 2, "sessions.usage and usage.cost ran sequentially (peak=\(peakUsage), \(usageMs) ms)")

        // 4. Stream 300 distinct sessions -> seqBySession must LRU-evict oldest ("s-0") when cap <= 256.
        let s0Seqs = Mutex<[Int]>([])
        let evTask = Task {
            for await ev in ocClient.events(matching: ["message.complete"]) where ev.sessionId == "agent:main:s-0" {
                if let seq = ev.seq { s0Seqs.withLock { $0.append(seq) } }
            }
        }
        defer { evTask.cancel() }
        try? await Task.sleep(for: .milliseconds(30))
        server.broadcastEvent(name: "chat", payload: ["state": "final", "sessionKey": "agent:main:s-0", "runId": "r-0", "message": ["content": "hi"]])
        #expect(await BotsTest.waitUntil(.seconds(2)) { s0Seqs.withLock { $0.count } == 1 })
        for i in 1...300 {
            server.broadcastEvent(name: "chat", payload: ["state": "final", "sessionKey": .string("agent:main:s-\(i)"),
                                                          "runId": .string("r-\(i)"), "message": ["content": "hi"]])
        }
        // Wait for the 300 events to process, then emit a second event for s-0.
        try? await Task.sleep(for: .milliseconds(350))
        server.broadcastEvent(name: "chat", payload: ["state": "final", "sessionKey": "agent:main:s-0", "runId": "r-0b", "message": ["content": "again"]])
        #expect(await BotsTest.waitUntil(.seconds(2)) { s0Seqs.withLock { $0.count } == 2 })
        let seqs = s0Seqs.withLock { $0 }
        // BEFORE on main: seqBySession never evicts -> seqs == [2, 4] (monotonically climbing).
        // AFTER (LRU <= 256): s-0 evicted after 300 newer sessions -> seqs resets to [2, 2] (seqs[1] == seqs[0]).
        #expect(seqs.count == 2 && seqs[1] == seqs[0], "seqBySession did not evict oldest session beyond 256 (s-0 seqs=\(seqs))")
    }

    // MARK: I-20 (P1) — MultiGatewayPool & SessionsViewController

    @Test func i20_multiGatewayPoolDeltaCoalesceStaggerAndMergedReload() async throws {
        let dir = BotsTest.tempDirectory()
        // 1. Secondary message.delta coalescing: 200 deltas -> 1 MainActor admission.
        let acc = GatewayAccount(id: "http://127.0.0.1:9911|qa", baseURL: URL(string: "http://127.0.0.1:9911")!, kind: .password, username: "qa", label: "Sec")
        let deltaClient = DeltaCountingClient(account: acc)
        let ctx = SecondaryGatewayContext(account: acc, cacheDirectory: dir, readOnlyGateway: false,
                                          hasSession: true, isSleepingCloud: false, isParkedAuth: false,
                                          initialBots: [], onUpdate: {}, onAuthParked: { _ in },
                                          faces: BotFaces(), moods: BotMoods())
        ctx.attachLive(client: deltaClient, active: true, occluded: false, powerSaving: false, listVisible: true)
        defer { ctx.tearDown(shutdownClient: true) }
        try? await Task.sleep(for: .milliseconds(30))
        for i in 0..<200 {
            deltaClient.emit(GatewayEvent(type: "message.delta", sessionId: "sess-1", seq: i + 1,
                                          payload: ["profile": "default", "text": .string("chunk \(i)")]))
        }
        try? await Task.sleep(for: .milliseconds(50))
        #expect(deltaClient.totalDeltas == 200)
        #expect(deltaClient.admittedDeltas <= 2,
                "secondary gateway admitted \(deltaClient.admittedDeltas)/200 message.deltas to @MainActor (expected <= 2)")

        // 2. Staggered dials for >= 2 secondary gateways.
        let vault = AccountVault(service: "hqn.tests.perf.pool.\(UUID().uuidString)", signedOutKey: "hqn.tests.perf.pool.so.\(UUID().uuidString)")
        defer { vault.removeAll() }
        let store = AccountStore(vault: vault)
        let accounts = (0..<4).map { i in
            StoredAccount(url: "http://127.0.0.1:\(9920 + i)", username: "qa",
                          cookies: [SavedCookie(name: "s", value: "\(i)", domain: "127.0.0.1")], label: "GW \(i)")
        }
        for a in accounts { try store.save(a) }
        let primary = try #require(accounts[0].gatewayAccount)
        let signIn = SignInService(store: store)
        let pool = MultiGatewayPool(signIn: signIn, cacheDirectory: dir, faces: BotFaces(), moods: BotMoods())
        defer { pool.tearDownAll() }
        var dialTimes: [ContinuousClock.Instant] = []
        pool.makeClient = { account in
            dialTimes.append(.now)
            return PoolFakeClient(account: account, profiles: [["name": "default", "display_name": "Hermes"]])
        }
        pool.reconcile(primaryId: primary.id, enabled: true)
        let immediateLive = pool.contexts.values.filter(\.hasLiveClient).count
        // BEFORE on main: all 3 secondary gateways dial synchronously in a single burst (immediateLive == 3).
        // AFTER: first attaches immediately (1), remaining 2 stagger (150-250ms apart).
        #expect(immediateLive == 1, "expected staggered dials (1 immediate), got \(immediateLive) simultaneous dials")
        #expect(await BotsTest.waitUntil(.seconds(2)) { pool.contexts.values.filter(\.hasLiveClient).count == 3 })
        #expect(dialTimes.count == 3)
        let spanMs = Int((dialTimes.last! - dialTimes.first!) / .milliseconds(1))
        #expect(spanMs >= 250, "3 secondary dials spanned only \(spanMs) ms (expected >= 250 ms staggered)")

        // 3. reloadMergedSessions() must not invalidate layout / setNeedsLayout when rows are unchanged.
        let wasOn = AllGatewaysMode.isOn
        let oldFilter = SessionGatewayScope.filter
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = try #require(scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first)
        let oldRoot = window.rootViewController
        let tabs = AllGatewaysDemo.install(in: window, openInitialChat: false, mergedSessions: true)
        let app = try #require(tabs.services as? AppModel)
        defer {
            window.rootViewController = oldRoot
            app.gatewayPool.tearDownAll(); app.sessionStore?.stop(); app.client?.shutdown()
            SessionGatewayScope.setFilter(oldFilter)
            AllGatewaysMode.isOn = wasOn
        }
        SessionGatewayScope.setFilter(.all)
        let list = tabs.sessionsViewController
        list.loadViewIfNeeded()
        #expect(await BotsTest.waitUntil(.seconds(5)) {
            list.reload(animated: false)
            return Set(list.mergedProjectionRows.map(\.accountId)).count == 3
        })
        list.view.layoutIfNeeded()
        list.collectionView.layoutIfNeeded()
        #expect(!list.view.layer.needsLayout())
        #expect(!list.collectionView.layer.needsLayout())
        // Reload again with ZERO changes: must not dirty layout or invalidate collectionViewLayout.
        list.reload(animated: false)
        #expect(!list.collectionView.layer.needsLayout(), "unchanged reloadMergedSessions() invalidated collectionView layout")
        #expect(!list.view.layer.needsLayout(), "unchanged reloadMergedSessions() dirtied view layout")
    }

    // MARK: I-21 (P1) — ChatCardsStore & HostedRooms

    private nonisolated final class PerfChatCardsSource: ChatCardsSource, @unchecked Sendable {
        let boardsTracker = PerfConcurrencyTracker()
        let boardTracker = PerfConcurrencyTracker()
        let taskTracker = PerfConcurrencyTracker()
        let boardReads = Mutex<[String]>([])
        let delayMs: Int
        let boardSlugs: [String]
        let todoParentsCount: Int

        init(boardSlugs: [String], todoParentsCount: Int = 0, delayMs: Int = 60) {
            self.boardSlugs = boardSlugs
            self.todoParentsCount = todoParentsCount
            self.delayMs = delayMs
        }

        func boards() async throws -> KanbanBoards {
            await boardsTracker.enter()
            try? await Task.sleep(for: .milliseconds(delayMs))
            await boardsTracker.exit()
            let metas = boardSlugs.map { slug -> JSONValue in
                ["slug": .string(slug), "name": .string(slug.uppercased()), "total": 1, "counts": ["todo": .number(Double(max(1, todoParentsCount))), "running": 1]]
            }
            return KanbanBoards(json: ["boards": .array(metas), "current": .string(boardSlugs.first ?? "b0")])
        }

        func board(_ slug: String) async throws -> KanbanBoard {
            boardReads.withLock { $0.append(slug) }
            await boardTracker.enter()
            try? await Task.sleep(for: .milliseconds(delayMs))
            await boardTracker.exit()
            var tasks: [JSONValue] = [
                ["id": .string("run-\(slug)"), "title": "Running", "assignee": "w", "status": "running", "session_id": "chat-1",
                 "link_counts": ["parents": 0, "children": 0]],
                ["id": "parent-1", "title": "Parent task", "assignee": "w", "status": "running", "session_id": .null,
                 "link_counts": ["parents": 0, "children": 0]],
            ]
            for i in 0..<todoParentsCount {
                tasks.append(["id": .string("todo-\(slug)-\(i)"), "title": .string("Todo \(i)"), "assignee": "w", "status": "todo",
                              "session_id": "chat-1", "link_counts": ["parents": 1, "children": 0]])
            }
            return KanbanBoard(json: ["columns": [["name": "running", "tasks": .array(tasks)]], "assignees": [], "now": 5000])
        }

        func task(_ id: String, board: String) async throws -> KanbanTaskDetail {
            await taskTracker.enter()
            try? await Task.sleep(for: .milliseconds(delayMs))
            await taskTracker.exit()
            return KanbanTaskDetail(json: ["task": ["id": .string(id), "title": "Todo", "status": "todo"],
                                           "links": ["parents": [["id": "parent-1", "title": "Parent task"]], "children": []]])!
        }
    }

    private nonisolated final class ScriptedKanbanSocket: KanbanEventsSocketing, @unchecked Sendable {
        var closeCode: Int? { nil }
        var refusedStatus: Int? { nil }
        func ping(timeout: Duration) async -> Bool { true }
        private let state = Mutex<State>(State())
        private struct State {
            var queue: [String] = []
            var waiter: CheckedContinuation<String, Error>?
            var closed = false
        }
        func push(_ text: String) {
            let cont: CheckedContinuation<String, Error>? = state.withLock { s in
                if let w = s.waiter { s.waiter = nil; return w }
                s.queue.append(text); return nil
            }
            cont?.resume(returning: text)
        }
        func receive() async throws -> String {
            try await withCheckedThrowingContinuation { cont in
                enum Action { case yield(String), fail, store }
                let action: Action = state.withLock { s in
                    if s.closed { return .fail }
                    if !s.queue.isEmpty { return .yield(s.queue.removeFirst()) }
                    s.waiter = cont
                    return .store
                }
                switch action {
                case .yield(let v): cont.resume(returning: v)
                case .fail: cont.resume(throwing: CancellationError())
                case .store: break
                }
            }
        }
        func close() {
            let w: CheckedContinuation<String, Error>? = state.withLock { s in
                s.closed = true; let c = s.waiter; s.waiter = nil; return c
            }
            w?.resume(throwing: CancellationError())
        }
    }

    @Test func i21_chatCardsSingleflightParallelCancelAndHostedRooms() async throws {
        // 1. ChatCardsStore: singleflight pollOnce/nudge, parallel boards (<=3), parallel parent tasks (<=3), wanted guard, cancelled rescans.
        let source = PerfChatCardsSource(boardSlugs: ["b0", "b1", "b2", "b3"], todoParentsCount: 4, delayMs: 60)
        let dialCalls = Mutex(0)
        let socketBox = Mutex<ScriptedKanbanSocket?>(nil)
        var timing = ChatCardsStore.Timing.standard
        timing.eventCoalesce = .milliseconds(120)
        timing.beatOpen = .seconds(30)
        timing.beatIdle = .seconds(30)
        let store = ChatCardsStore(
            source: source,
            dial: { _ in
                dialCalls.withLock { $0 += 1 }
                let s = ScriptedKanbanSocket()
                socketBox.withLock { $0 = s }
                return s
            },
            timing: timing,
            sleep: { _ in try? await Task.sleep(for: .seconds(60)) }
        )
        defer { store.reset() }

        // chatOpened while wanted == false must NOT dial sockets.
        store.chatOpened()
        try? await Task.sleep(for: .milliseconds(40))
        #expect(dialCalls.withLock { $0 } == 0, "chatOpened dialed sockets while wanted == false")
        store.chatClosed()

        // 1a. Initial pollOnce must fetch boards and parent tasks in bounded parallel (2..3, not sequential 1).
        store.setWanted(true)
        #expect(await BotsTest.waitUntil(.seconds(4)) { store.byBoard.count == 4 })
        let peakBoardReads = await source.boardTracker.peak
        let peakTaskReads = await source.taskTracker.peak
        #expect(peakBoardReads >= 2 && peakBoardReads <= 3, "board fetches were sequential/unbounded (peak=\(peakBoardReads))")
        #expect(peakTaskReads >= 2 && peakTaskReads <= 3, "parent task fetches were sequential/unbounded (peak=\(peakTaskReads))")

        // 1b. Concurrent nudges must singleflight (peak boards() == 1).
        await source.boardsTracker.reset()
        store.nudge()
        store.nudge()
        try? await Task.sleep(for: .milliseconds(250))
        let peakBoards = await source.boardsTracker.peak
        #expect(peakBoards == 1, "nudge() overlapped pollOnce() (peak boards()=\(peakBoards))")

        // Scheduled rescan must be cancelled by setWanted(false).
        store.chatOpened()
        #expect(await BotsTest.waitUntil(.seconds(2)) { socketBox.withLock { $0 != nil } })
        let readsBeforeEvent = source.boardReads.withLock { $0.count }
        socketBox.withLock { $0 }?.push(#"{"cursor":1,"events":[{"id":1,"kind":"task.updated"}]}"#)
        try? await Task.sleep(for: .milliseconds(30))
        store.setWanted(false)
        try? await Task.sleep(for: .milliseconds(250))
        let readsAfterStop = source.boardReads.withLock { $0.count }
        #expect(readsAfterStop == readsBeforeEvent,
                "untracked rescan fired \(readsAfterStop - readsBeforeEvent) board read(s) after setWanted(false)")

        // 2. HostedRooms: parallel groups.list (<=3), singleflight readState, no double groups.log in watch().
        let dir = BotsTest.tempDirectory()
        let account = GatewayAccount(id: "http://127.0.0.1:9971|hosted-perf", baseURL: URL(string: "http://127.0.0.1:9971")!,
                                     kind: .password, username: "qa", label: "Perf")
        let client = BotsFakeGatewayClient(account: account)
        let owners = (0..<6).map { "bot-\($0)" }
        let roster = BotsTest.profilesResult(owners.map { BotsTest.row($0, display: $0, meta: [:]) })
        let listTracker = PerfConcurrencyTracker()
        let stateTracker = PerfConcurrencyTracker()
        let stateCalls = Mutex(0)
        let logCalls = Mutex(0)
        client.on("profiles.list") { _ in roster }
        client.on("groups.list") { params in
            await listTracker.enter()
            try? await Task.sleep(for: .milliseconds(60))
            await listTracker.exit()
            if params["profile"]?.string == "bot-0" {
                return ["rooms": [["room_id": "room-1", "name": "Perf Room", "members": HostedFakeGateway.members,
                                   "revision": 1, "latest_seq": 1]]]
            }
            return ["rooms": []]
        }
        client.on("groups.state") { _ in
            stateCalls.withLock { $0 += 1 }
            await stateTracker.enter()
            try? await Task.sleep(for: .milliseconds(70))
            await stateTracker.exit()
            return ["room": ["room_id": "room-1", "name": "Perf Room", "members": HostedFakeGateway.members,
                             "revision": 1, "latest_seq": 1],
                    "driver_status": ["working": false, "member_activity": [], "pending_actions": []]]
        }
        client.on("groups.log") { _ in
            logCalls.withLock { $0 += 1 }
            return ["events": [["seq": 1, "event_id": "e1", "kind": "message.user", "actor": ["kind": "user", "id": "desktop"],
                                "payload": ["text": "Hi", "thread_id": "t1"], "created_at": 1_800_000_001]],
                    "cursor": 1, "latest_seq": 1, "has_more": false, "authority": ["gateway_id": "g", "epoch": 1]]
        }

        let bots = BotStore(client: client, account: account, cacheDirectory: dir, timing: .fast)
        defer { bots.stop() }
        #expect(await BotsTest.waitUntil(.seconds(3)) { bots.phase == .full })
        let groupStore = GroupStore(account: account, directory: dir, bots: bots)
        let hosted = HostedRooms(store: groupStore, client: client)
        hosted.pollEvery = 5.0
        defer { hosted.shutdown(); groupStore.close() }
        hosted.refresh(force: true)
        #expect(await BotsTest.waitUntil(.seconds(3)) { groupStore.room("gw:bot-0/room-1") != nil })
        let peakGroupList = await listTracker.peak
        #expect(peakGroupList >= 2 && peakGroupList <= 3, "HostedRooms.list ran sequentially/unbounded (peak=\(peakGroupList))")

        // Watch room once: cursor is already 1 after initial pull (or catches up in readState); must NOT call groups.log twice on one tick.
        #expect(await BotsTest.waitUntil(.seconds(2)) { groupStore.room("gw:bot-0/room-1")?.hosted?.cursor == 1 })
        logCalls.withLock { $0 = 0 }
        stateCalls.withLock { $0 = 0 }
        hosted.roomShown("gw:bot-0/room-1", true)
        #expect(await BotsTest.waitUntil(.seconds(2)) { stateCalls.withLock { $0 } >= 1 })
        try? await Task.sleep(for: .milliseconds(120))
        let redundantLogCalls = logCalls.withLock { $0 }
        #expect(redundantLogCalls == 0, "HostedRooms.watch called groups.log \(redundantLogCalls) time(s) despite latest_seq <= cursor")

        // Burst 4 groups.changed events -> readState must singleflight (peak == 1).
        await stateTracker.reset()
        for i in 0..<4 {
            hosted.handleGroupsChanged(["room_ids": ["room-1"], "broadcast_id": .string("g-bc-\(i)")])
        }
        try? await Task.sleep(for: .milliseconds(250))
        let peakState = await stateTracker.peak
        #expect(peakState == 1, "handleGroupsChanged spawned \(peakState) overlapping readState calls")
    }

    // MARK: I-22 (P1) — GatewaySwitcherModel

    private nonisolated final class DelayedParkedProbe: ParkedAccountReading, Sendable {
        let tracker: PerfConcurrencyTracker
        let delayMs: Int
        init(tracker: PerfConcurrencyTracker, delayMs: Int = 60) {
            self.tracker = tracker
            self.delayMs = delayMs
        }
        func read(id: String, profile: String?) async throws -> AccountProbe.Answer {
            await tracker.enter()
            try? await Task.sleep(for: .milliseconds(delayMs))
            await tracker.exit()
            return .session(["id": .string(id), "message_count": 2, "last_active": 100, "unread": false])
        }
        func finish() {}
    }

    @Test func i22_gatewaySwitcherParallelProbesAndDiffOnlyOnChange() async throws {
        let vault = AccountVault(service: "hqn.tests.perf.sw.\(UUID().uuidString)", signedOutKey: "hqn.tests.perf.sw.so.\(UUID().uuidString)")
        defer { vault.removeAll() }
        let store = AccountStore(vault: vault)
        let currentStored = StoredAccount(url: "http://127.0.0.1:9930", username: "qa",
                                          cookies: [SavedCookie(name: "s", value: "0", domain: "127.0.0.1")])
        let parkedA = StoredAccount(url: "http://127.0.0.1:9931", username: "qa",
                                    cookies: [SavedCookie(name: "s", value: "1", domain: "127.0.0.1")])
        let parkedB = StoredAccount(url: "http://127.0.0.1:9932", username: "qa",
                                    cookies: [SavedCookie(name: "s", value: "2", domain: "127.0.0.1")])
        for a in [currentStored, parkedA, parkedB] { try store.save(a) }
        let dir = BotsTest.tempDirectory()
        for acc in [try #require(parkedA.gatewayAccount), try #require(parkedB.gatewayAccount)] {
            let profiles: [JSONValue] = (0..<6).map { i in
                ["name": .string("bot-\(i)"), "canonical_session": ["id": .string("s-\(i)"), "last_active": 100, "message_count": 2]]
            }
            try JSONEncoder().encode(RosterCacheFile(at: 1000, profiles: profiles))
                .write(to: RosterDisk.url(dir, RosterDisk.rosterKind, acc))
        }

        let tracker = PerfConcurrencyTracker()
        let switcher = GatewaySwitcherModel(store: store, directory: dir)
        switcher.currentId = { currentStored.gatewayAccount?.id }
        switcher.makeProbe = { _ in DelayedParkedProbe(tracker: tracker, delayMs: 60) }

        let start = ContinuousClock.now
        await switcher.check(force: true)
        let elapsedMs = Int((ContinuousClock.now - start) / .milliseconds(1))
        let peak = await tracker.peak
        #expect(peak >= 2 && peak <= 3, "GatewaySwitcherModel probed sequentially (peak=\(peak), \(elapsedMs) ms)")
        #expect(elapsedMs < 520, "12 parked bots took \(elapsedMs) ms (expected parallel < 520 ms vs ~720 ms sequential)")

        // Second check with identical results must fire onChange 0 times.
        var changeCalls = 0
        switcher.onChange = { changeCalls += 1 }
        await switcher.check(force: true)
        #expect(changeCalls == 0, "GatewaySwitcherModel fired onChange \(changeCalls) time(s) on zero diff")
    }

    // MARK: Core I-26 / I-36 — GatewaySync, BotPhotoStore & UiPreferencesSync

    @Test func i26_i36_gatewaySyncBotPhotoStoreAndUiPreferencesSync() async throws {
        // 1. GatewaySync.shutdown() must not synchronously block @MainActor waiting on knownDiskQueue encode+write.
        let dir = BotsTest.tempDirectory()
        let defaults = UserDefaults(suiteName: "hq.perf.gwsync.\(UUID().uuidString)")!
        let server = SyncFakeServer()
        let client = FakeGatewayClient()
        client.onCall { m, p in server.handle(m, p) }
        final class LargeDoc: GatewaySynced {
            let syncName = "big"
            let payload: JSONValue
            init() {
                var obj: [String: JSONValue] = [:]
                let value = String(repeating: "v", count: 200)
                for i in 0..<25000 { obj["key-\(i)"] = .string(value) }
                payload = .object(obj)
            }
            func syncValue() -> JSONValue { payload }
            func adoptSynced(_ value: JSONValue, merge: GatewaySyncMerge, base: JSONValue?) {}
        }
        let gwSync = GatewaySync(client: client, accountId: "http://127.0.0.1:9940|qa", deviceName: "iPhone",
                                 defaults: defaults, knownDirectory: dir, defaultRow: { nil })
        gwSync.debounceNanoseconds = 1_000_000_000_000
        gwSync.register(LargeDoc())
        let shutdownStart = ContinuousClock.now
        gwSync.shutdown()
        let shutdownMs = Int((ContinuousClock.now - shutdownStart) / .milliseconds(1))
        #expect(shutdownMs < 20, "GatewaySync.shutdown() blocked @MainActor for \(shutdownMs) ms on knownDiskQueue.sync")

        // 1b. GatewaySync.forget emptying all docs must not resurrect pre-forget bytes from disk on immediate re-init,
        // and back-to-back forget + forgetAccountSettings must both persist (cold cache & on disk).
        @MainActor final class SimpleDoc: GatewaySynced {
            let syncName: String
            var value: JSONValue
            init(_ name: String, _ value: JSONValue) { self.syncName = name; self.value = value }
            func syncValue() -> JSONValue { value }
            func adoptSynced(_ value: JSONValue, merge: GatewaySyncMerge, base: JSONValue?) {
                if merge != .rebase { self.value = value }
            }
        }
        func knownFileURL(accountId: String, dir: URL) -> URL {
            let hash = SHA256.hash(data: Data(accountId.utf8)).map { String(format: "%02x", $0) }.joined().prefix(16)
            return dir.appending(path: "sync-\(hash).json")
        }
        let arranged: JSONValue = ["order": ["b", "a"], "colors": ["s1": 3]]
        let emptyLists: JSONValue = ["order": [], "colors": [:]]
        // (a) Warm-cache forget emptying the sole doc, followed immediately (before async disk delete) by re-init.
        let forgetDir1 = BotsTest.tempDirectory()
        let forgetDefaults1 = UserDefaults(suiteName: "hq.perf.gwforget1.\(UUID().uuidString)")!
        let forgetServer1 = SyncFakeServer()
        let forgetClient1 = FakeGatewayClient()
        forgetClient1.onCall { m, p in forgetServer1.handle(m, p) }
        let acc1 = "http://127.0.0.1:9945|qa"
        let doc1 = SimpleDoc("lists", emptyLists)
        let sync1 = GatewaySync(client: forgetClient1, accountId: acc1, deviceName: "iPhone", defaults: forgetDefaults1,
                                knownDirectory: forgetDir1, defaultRow: { RosterProfile(json: forgetServer1.row) })
        sync1.debounceNanoseconds = 1_000_000_000_000
        sync1.register(doc1)
        doc1.value = arranged
        sync1.changed("lists")
        sync1.pulled(); await sync1.flushNow(); sync1.pulled()
        sync1.shutdown()
        let url1 = knownFileURL(accountId: acc1, dir: forgetDir1)
        #expect(await BotsTest.waitUntil(.seconds(2)) { FileManager.default.fileExists(atPath: url1.path) })
        let writesBeforeForget1 = forgetServer1.writes
        GatewaySync.forget(accountId: acc1, documents: ["lists"], defaults: forgetDefaults1, knownDirectory: forgetDir1)
        // Immediate re-init with empty local doc must treat lists as forgotten (adopt gateway copy, 0 writes).
        let doc1After = SimpleDoc("lists", emptyLists)
        let sync1After = GatewaySync(client: forgetClient1, accountId: acc1, deviceName: "iPhone", defaults: forgetDefaults1,
                                     knownDirectory: forgetDir1, defaultRow: { RosterProfile(json: forgetServer1.row) })
        sync1After.debounceNanoseconds = 1_000_000_000_000
        sync1After.register(doc1After)
        sync1After.pulled(); await sync1After.flushNow(); sync1After.pulled()
        #expect(doc1After.value == arranged, "warm-cache forget emptying all docs resurrected stale disk bytes")
        #expect(forgetServer1.writes == writesBeforeForget1, "warm-cache forget overwrote gateway with empty store")
        sync1After.shutdown()

        // (b) Cold-cache back-to-back forget + forgetAccountSettings: immediate re-init & on-disk convergence.
        let accKey = "modelPrefs.\(SyncedSettingKeys.accountToken)"
        let fullSettings: JSONValue = [accKey: "fast", "globalTheme": "dark"]
        let partialSettings: JSONValue = ["globalTheme": "dark"]
        let initialDiskPayload: [String: JSONValue] = ["lists": arranged, "settings": fullSettings]
        let forgetDir2 = BotsTest.tempDirectory()
        let forgetDefaults2 = UserDefaults(suiteName: "hq.perf.gwforget2.\(UUID().uuidString)")!
        let forgetServer2 = SyncFakeServer()
        forgetServer2.put("hermes-hq-sync.lists", ["v": 1, "at": 1000, "by": "Mac", "data": arranged])
        forgetServer2.put("hermes-hq-sync.settings", ["v": 1, "at": 1000, "by": "Mac", "data": fullSettings])
        let forgetClient2 = FakeGatewayClient()
        forgetClient2.onCall { m, p in forgetServer2.handle(m, p) }
        let acc2 = "http://127.0.0.1:9946|qa"
        let url2 = knownFileURL(accountId: acc2, dir: forgetDir2)
        try JSONEncoder().encode(initialDiskPayload).write(to: url2, options: .atomic)
        GatewaySync.forget(accountId: acc2, documents: ["lists"], defaults: forgetDefaults2, knownDirectory: forgetDir2)
        GatewaySync.forgetAccountSettings(accountId: acc2, defaults: forgetDefaults2, knownDirectory: forgetDir2)
        let listsDoc2 = SimpleDoc("lists", emptyLists)
        let settingsDoc2 = SimpleDoc("settings", partialSettings)
        let sync2 = GatewaySync(client: forgetClient2, accountId: acc2, deviceName: "iPhone", defaults: forgetDefaults2,
                                knownDirectory: forgetDir2, defaultRow: { RosterProfile(json: forgetServer2.row) })
        sync2.debounceNanoseconds = 1_000_000_000_000
        sync2.register(listsDoc2); sync2.register(settingsDoc2)
        sync2.pulled(); await sync2.flushNow(); sync2.pulled()
        #expect(listsDoc2.value == arranged, "back-to-back forget dropped lists forget")
        #expect(settingsDoc2.value[accKey] == "fast", "back-to-back forgetAccountSettings was dropped")
        sync2.shutdown()

        // Verify disk convergence of back-to-back forget + forgetAccountSettings without an intervening flush.
        let forgetDir3 = BotsTest.tempDirectory()
        let forgetDefaults3 = UserDefaults(suiteName: "hq.perf.gwforget3.\(UUID().uuidString)")!
        let acc3 = "http://127.0.0.1:9947|qa"
        let url3 = knownFileURL(accountId: acc3, dir: forgetDir3)
        try JSONEncoder().encode(initialDiskPayload).write(to: url3, options: .atomic)
        GatewaySync.forget(accountId: acc3, documents: ["lists"], defaults: forgetDefaults3, knownDirectory: forgetDir3)
        GatewaySync.forgetAccountSettings(accountId: acc3, defaults: forgetDefaults3, knownDirectory: forgetDir3)
        #expect(await BotsTest.waitUntil(.seconds(2)) {
            guard let data = try? Data(contentsOf: url3),
                  let saved = try? JSONDecoder().decode([String: JSONValue].self, from: data) else { return false }
            return saved["lists"] == nil && saved["settings"]?[accKey] == nil && saved["settings"]?["globalTheme"] == "dark"
        }, "back-to-back forget + forgetAccountSettings did not converge on disk")

        // 2. BotPhotoStore must defer index.json read & fileExists verification off @MainActor when BotStore has a LaunchStoreSnapshot.
        let photoDir = BotsTest.tempDirectory()
        let photoAcc = GatewayAccount(id: "http://127.0.0.1:9941|qa", baseURL: URL(string: "http://127.0.0.1:9941")!,
                                      kind: .password, username: "qa", label: "Photo")
        let photoClient = BotsFakeGatewayClient(account: photoAcc)
        let photoFolder = BotPhotoStore.folder(photoDir, photoAcc)
        try FileManager.default.createDirectory(at: photoFolder, withIntermediateDirectories: true)
        let entry = BotPhotoEntry(verdict: .photo, fingerprint: "fp1", bots: 1, head: 0, at: 1000, w: 64, h: 64)
        let indexFile = BotPhotoIndexFile(version: 1, entries: ["ivy": entry], order: ["ivy"], assets: true)
        let indexURL = photoFolder.appendingPathComponent(BotPhotoStore.indexName)
        let photoURL = BotPhotoStore.fileURL(photoFolder, "ivy")
        try JSONEncoder().encode(indexFile).write(to: indexURL)
        try Data([0x89, 0x50, 0x4E, 0x47]).write(to: photoURL)

        let snap = await LaunchStoreSnapshot.load(account: photoAcc, directory: photoDir)
        let botStore = BotStore(client: photoClient, account: photoAcc, cacheDirectory: photoDir, timing: .fast, autoStart: false, snapshot: snap)
        defer { botStore.stop() }
        // BEFORE on main: BotPhotoStore.init synchronously ran RosterDisk.read on @MainActor -> entries is already populated synchronously.
        // AFTER: BotPhotoStore defers index + fileExists off-main when snapshot is supplied -> entries is empty synchronously, then hydrates off-main.
        #expect(botStore.photos.entries.isEmpty, "BotPhotoStore synchronously ran RosterDisk.read on @MainActor during init")
        #expect(await BotsTest.waitUntil(.seconds(2)) { botStore.photos.supportsAssets && botStore.photos.entries["ivy"] != nil },
                "BotPhotoStore failed to hydrate index off-main")
        // Remove the file AFTER off-main verification completed: if hasPhoto still runs sync fileExists on @MainActor, it returns false.
        try FileManager.default.removeItem(at: photoURL)
        #expect(botStore.photos.hasPhoto("ivy") == true, "BotPhotoStore ran sync fileExists on @MainActor in hasPhoto()")

        // 2b. Fast profiles.list arriving before deferred index preload completes must NOT wipe index.json or re-fetch cached avatars.
        let raceDir = BotsTest.tempDirectory()
        let raceAcc = GatewayAccount(id: "http://127.0.0.1:9948|qa", baseURL: URL(string: "http://127.0.0.1:9948")!,
                                     kind: .password, username: "qa", label: "PhotoRace")
        let raceClient = BotsFakeGatewayClient(account: raceAcc)
        let raceFolder = BotPhotoStore.folder(raceDir, raceAcc)
        try FileManager.default.createDirectory(at: raceFolder, withIntermediateDirectories: true)
        let raceIndexURL = raceFolder.appendingPathComponent(BotPhotoStore.indexName)
        let racePhotoURL = BotPhotoStore.fileURL(raceFolder, "ivy")
        try JSONEncoder().encode(indexFile).write(to: raceIndexURL)
        try Data([0x89, 0x50, 0x4E, 0x47]).write(to: racePhotoURL)
        let raceSnap = await LaunchStoreSnapshot.load(account: raceAcc, directory: raceDir)
        let raceBotStore = BotStore(client: raceClient, account: raceAcc, cacheDirectory: raceDir, timing: .fast, autoStart: false, snapshot: raceSnap)
        defer { raceBotStore.stop() }
        raceBotStore.photos.start()
        let ivyRow = try #require(RosterProfile(json: ["name": "ivy", "has_avatar": true, "avatar_fingerprint": "fp1",
                                                       "ui_meta_revisions": ["hermes-bots": 1, "dispatch-head": 0]]))
        raceBotStore.photos.rowsArrived([ivyRow], order: ["ivy"], issuedAt: Date())
        #expect(await BotsTest.waitUntil(.seconds(2)) { raceBotStore.photos.supportsAssets && raceBotStore.photos.entries["ivy"]?.fingerprint == "fp1" },
                "fast rowsArrived during deferred load wiped cached photo entry")
        try? await Task.sleep(for: .milliseconds(100))
        BotPhotoDisk.shared.flush()
        #expect(raceBotStore.photos.fetchCount == 0, "fast rowsArrived during deferred load triggered \(raceBotStore.photos.fetchCount) redundant avatar fetch(es)")
        let diskIndexAfterRace = RosterDisk.read(BotPhotoIndexFile.self, from: raceIndexURL)
        #expect(diskIndexAfterRace?.entries["ivy"]?.fingerprint == "fp1", "fast rowsArrived overwrote index.json with empty entries")

        // 3. UiPreferencesSync: must pause local poll while occluded AND stretch while powerSaving (not raw Timer).
        let prevVis = AppVisibility.shared.visibleOverride
        let prevPower = PowerState.shared.override
        defer {
            AppVisibility.shared.visibleOverride = prevVis
            PowerState.shared.override = prevPower
        }
        let uiDefaults = UserDefaults(suiteName: "hq.perf.uiprefs.\(UUID().uuidString)")!
        let localChannel = CountingLocalPrefsChannel()
        let uiSync = UiPreferencesSync(
            accountId: "http://127.0.0.1:9942|qa",
            modelPrefs: ModelPrefs(accountId: "http://127.0.0.1:9942|qa", defaults: uiDefaults),
            providerPrefs: ProviderPrefsStore(fileURL: nil),
            localChannel: localChannel,
            catalogCache: ModelCatalogCache(),
            defaults: uiDefaults
        )
        uiSync.localPollInterval = 0.12
        defer { uiSync.stop() }

        // While occluded: 0 quickStat wakeups.
        AppVisibility.shared.visibleOverride = false
        PowerState.shared.override = false
        uiSync.start()
        try? await Task.sleep(for: .milliseconds(80)) // let initial start pull settle
        localChannel.resetStats()
        try? await Task.sleep(for: .milliseconds(420))
        let occludedStats = localChannel.statCount
        #expect(occludedStats == 0, "UiPreferencesSync fired \(occludedStats) poll wakeups while occluded")

        // While visible + PowerState saving: 0.12s stretches 3x to 0.36s -> at most 1 poll in 400ms (raw Timer fires 3+).
        AppVisibility.shared.visibleOverride = true
        PowerState.shared.override = true
        try? await Task.sleep(for: .milliseconds(60))
        localChannel.resetStats()
        try? await Task.sleep(for: .milliseconds(400))
        let savingStats = localChannel.statCount
        #expect(savingStats <= 1, "UiPreferencesSync ignored PowerState.saving and fired \(savingStats) polls in 400 ms")
    }
}
