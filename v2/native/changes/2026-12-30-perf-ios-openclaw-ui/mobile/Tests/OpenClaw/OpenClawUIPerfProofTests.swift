// Proof-first performance test suite for HQ 2 iOS OpenClaw UI Surfaces (Lane F: I-14, I-15, I-16, I-26, I-31, I-32, I-33, I-36).
// Fictional stand-ins only (`example.com`, `otto`, `wren`, `ivy`, loopback `127.0.0.1`).

import CryptoKit
import Foundation
import Network
import Observation
import SwiftUI
import Synchronization
import Testing
import UIKit
import WebKit
@testable import HermesHQNative

// MARK: - Deterministic Recording Client & Loopback Harness

private nonisolated final class LaneFPerfClient: OpenClawNativeRPC, Sendable {
    struct RecordedCall: Sendable {
        var method: String
        var params: JSONValue
    }

    private struct State {
        var calls: [RecordedCall] = []
        var handlers: [String: @Sendable (JSONValue) async throws -> JSONValue] = [:]
        var fallback: (@Sendable (String, JSONValue) async throws -> JSONValue)?
        var inFlight = 0
        var maxConcurrent = 0
        var perMethodInFlight: [String: Int] = [:]
        var perMethodMaxConcurrent: [String: Int] = [:]
        var defaultDelayMs: Int = 0
        var recentEvents: [JSONValue] = []
    }

    let account: GatewayAccount
    let capabilities: GatewayCapabilities = .openClawStock

    private let state = Mutex(State())
    private let eventHub = Broadcast<GatewayEvent>()
    private let openClawEventHub = Broadcast<OpenClawServerEvent>()
    private let terminalDataHub = OpenClawTerminalDataHub()
    private let handshakeInfo: Locked<OpenClawHandshakeInfo>
    private let handshakeHub = Broadcast<OpenClawHandshakeInfo>()
    private let connectionStateHub = StateHub(.ready)

    init(
        baseURL: URL = URL(string: "https://gateway.example.com")!,
        handshake: OpenClawHandshakeInfo = OpenClawHandshakeInfo(
            serverVersion: "2026.10.2-demo",
            connId: "conn-lane-f-1",
            authMethod: "token",
            authRole: "operator",
            grantedScopes: [
                "operator.read", "operator.write", "operator.approvals",
                "operator.admin", "operator.questions", "operator.pairing",
                "operator.sessions.write",
            ],
            advertisedMethods: [],
            advertisedEvents: [],
            serverCapabilities: [],
            isPopulated: true
        )
    ) {
        self.account = GatewayAccount(
            id: "\(baseURL.absoluteString)|openclaw",
            baseURL: baseURL,
            kind: .openclaw,
            username: nil,
            label: "Demo OpenClaw",
            engine: .openclaw
        )
        self.handshakeInfo = Locked(handshake)
    }

    var stateSnapshot: ConnectionState { connectionStateHub.value }
    var connectionState: ConnectionState { connectionStateHub.value }
    var latestReady: JSONValue? { .object(["engine": .string("openclaw"), "version": .string(handshakeInfo.value.serverVersion)]) }
    var openClawHandshake: OpenClawHandshakeInfo { handshakeInfo.value }

    var recordedCalls: [RecordedCall] { state.withLock { $0.calls } }
    var maxConcurrent: Int { state.withLock { $0.maxConcurrent } }
    func maxConcurrent(for method: String) -> Int { state.withLock { $0.perMethodMaxConcurrent[method] ?? 0 } }
    func callCount(_ method: String) -> Int { state.withLock { $0.calls.filter { $0.method == method }.count } }

    func setDefaultDelayMs(_ ms: Int) { state.withLock { $0.defaultDelayMs = ms } }

    func resetMetrics() {
        state.withLock { s in
            s.calls.removeAll()
            s.maxConcurrent = 0
            s.perMethodMaxConcurrent.removeAll()
        }
    }

    func on(_ method: String, handler: @escaping @Sendable (JSONValue) async throws -> JSONValue) {
        state.withLock { $0.handlers[method] = handler }
    }

    func onAny(_ handler: @escaping @Sendable (String, JSONValue) async throws -> JSONValue) {
        state.withLock { $0.fallback = handler }
    }

    func emitOpenClawEvent(name: String, payload: JSONValue, seq: Int? = nil) {
        let entry: JSONValue = .object([
            "ts": .number(Date().timeIntervalSince1970 * 1000),
            "event": .string(name),
            "seq": seq.map { .number(Double($0)) } ?? .null,
            "payload": payload,
        ])
        state.withLock { s in
            s.recentEvents.append(entry)
            if s.recentEvents.count > 100 { s.recentEvents.removeFirst(s.recentEvents.count - 100) }
        }
        openClawEventHub.yield(OpenClawServerEvent(name: name, payload: payload, seq: seq, receivedAt: Date()))
        eventHub.yield(GatewayEvent(type: "openclaw.event.\(name)", sessionId: payload["sessionKey"]?.string ?? "", seq: seq, payload: payload))
        eventHub.yield(GatewayEvent(type: "openclaw.raw_event", sessionId: "", seq: seq, payload: .object([
            "event": .string(name),
            "payload": payload,
        ])))
    }

    func openClawRequest(_ method: String, params: JSONValue, timeout: Duration, requestId: String?) async throws -> JSONValue {
        try await dispatch(method: method, params: params)
    }

    func handshakeUpdates() -> AsyncStream<OpenClawHandshakeInfo> { handshakeHub.subscribe(first: handshakeInfo.value) }
    func openClawEvents(matching names: Set<String>) -> AsyncStream<OpenClawServerEvent> {
        names.isEmpty ? openClawEventHub.subscribe() : openClawEventHub.subscribe(where: { names.contains($0.name) })
    }
    func terminalDataStream() -> AsyncStream<OpenClawTerminalDataChunk> { terminalDataHub.subscribe() }
    func openClawRecentEvents() -> [JSONValue] { state.withLock { $0.recentEvents } }
    func liveSocket(_ request: URLRequest) throws -> URLSessionWebSocketTask {
        URLSession.shared.webSocketTask(with: request)
    }

    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        throw HTTPError(status: 404, body: "unmocked \(method) \(path)")
    }
    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
        try await dispatch(method: method, params: params)
    }
    func events() -> AsyncStream<GatewayEvent> { eventHub.subscribe() }
    func events(matching types: Set<String>) -> AsyncStream<GatewayEvent> { eventHub.subscribe(where: { types.contains($0.type) }) }
    func events(where predicate: @escaping @Sendable (GatewayEvent) -> Bool) -> AsyncStream<GatewayEvent> { eventHub.subscribe(where: predicate) }
    func connectionStates() -> AsyncStream<ConnectionState> { connectionStateHub.subscribe() }
    func appDidBecomeActive() {}
    func appDidEnterBackground() {}
    func holdThroughBackground(_ on: Bool) {}
    func shutdown() {
        eventHub.finish()
        openClawEventHub.finish()
        terminalDataHub.finish()
        handshakeHub.finish()
        connectionStateHub.finish()
    }

    private func dispatch(method: String, params: JSONValue) async throws -> JSONValue {
        let (handler, fallback, delayMs) = state.withLock { s -> ((@Sendable (JSONValue) async throws -> JSONValue)?, (@Sendable (String, JSONValue) async throws -> JSONValue)?, Int) in
            s.calls.append(RecordedCall(method: method, params: params))
            s.inFlight += 1
            if s.inFlight > s.maxConcurrent { s.maxConcurrent = s.inFlight }
            let mIn = (s.perMethodInFlight[method] ?? 0) + 1
            s.perMethodInFlight[method] = mIn
            if mIn > (s.perMethodMaxConcurrent[method] ?? 0) { s.perMethodMaxConcurrent[method] = mIn }
            return (s.handlers[method], s.fallback, s.defaultDelayMs)
        }
        defer {
            state.withLock { s in
                s.inFlight = max(0, s.inFlight - 1)
                s.perMethodInFlight[method] = max(0, (s.perMethodInFlight[method] ?? 1) - 1)
            }
        }
        if delayMs > 0 {
            try await Task.sleep(for: .milliseconds(delayMs))
        }
        if let handler { return try await handler(params) }
        if let fallback { return try await fallback(method, params) }
        return .object(["ok": .bool(true)])
    }
}

/// Minimal loopback TCP listener on 127.0.0.1 for HTTP widget HTML / blackholed probe / WS tests.
private nonisolated final class LaneFLoopbackServer: Sendable {
    enum Mode: Sendable {
        case httpOK(String)
        case blackhole
        case wsKeepOpen
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "lane-f.perf.loopback")
    private let requests = Locked<[String]>([])
    private let connections = Locked<[NWConnection]>([])
    let port: UInt16
    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)")! }
    var receivedPaths: [String] { requests.value }

    init(mode: Mode) throws {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let listener = try NWListener(using: params, on: .any)
        self.listener = listener
        let ready = DispatchSemaphore(value: 0)
        let boundPort = Locked<UInt16>(0)
        listener.stateUpdateHandler = { state in
            if case .ready = state {
                boundPort.set(listener.port?.rawValue ?? 0)
                ready.signal()
            } else if case .failed = state {
                ready.signal()
            }
        }
        let reqs = self.requests
        let conns = self.connections
        let q = self.queue
        listener.newConnectionHandler = { conn in
            conns.mutate { $0.append(conn) }
            conn.start(queue: q)
            if case .blackhole = mode {
                // Accept socket and never write a response to simulate an unreachable/blackholed sandbox port.
                conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in }
                return
            }
            conn.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { data, _, _, _ in
                let text = data.map { String(decoding: $0, as: UTF8.self) } ?? ""
                let firstLine = text.split(separator: "\r\n").first.map(String.init) ?? ""
                let parts = firstLine.split(separator: " ")
                let path = parts.count >= 2 ? String(parts[1]) : "/"
                reqs.mutate { $0.append(path) }
                switch mode {
                case .httpOK(let html):
                    let body = Data(html.utf8)
                    let header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
                    var payload = Data(header.utf8)
                    payload.append(body)
                    conn.send(content: payload, completion: .contentProcessed { _ in conn.cancel() })
                case .wsKeepOpen:
                    var key = ""
                    for line in text.components(separatedBy: "\r\n") {
                        if line.lowercased().hasPrefix("sec-websocket-key:") {
                            key = line.dropFirst("sec-websocket-key:".count).trimmingCharacters(in: .whitespaces)
                        }
                    }
                    let accept = Self.wsAccept(key)
                    let resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
                    conn.send(content: Data(resp.utf8), completion: .contentProcessed { _ in })
                case .blackhole:
                    break
                }
            }
        }
        listener.start(queue: queue)
        _ = ready.wait(timeout: .now() + 3)
        let p = boundPort.value
        guard p != 0 else { throw URLError(.cannotOpenFile) }
        self.port = p
    }

    func stop() {
        listener.cancel()
        let active = connections.mutate { c -> [NWConnection] in defer { c.removeAll() }; return c }
        active.forEach { $0.cancel() }
    }

    private static func wsAccept(_ key: String) -> String {
        let input = Data((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").utf8)
        let digest = Insecure.SHA1.hash(data: input)
        return Data(digest).base64EncodedString()
    }
}

/// Hosts a SwiftUI view inside an active UIWindow for the lifetime of a test.
@MainActor
private final class HostedTestWindow<Content: View> {
    let window: UIWindow
    let host: UIHostingController<Content>

    init?(_ view: Content) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let host = UIHostingController(rootView: view)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        self.window = window
        self.host = host
    }

    func tearDown() {
        window.rootViewController = nil
        window.isHidden = true
    }

    func captureRGBA() -> [UInt8] {
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        let w = Int(window.bounds.width)
        let h = Int(window.bounds.height)
        let bytesPerRow = w * 4
        var buffer = [UInt8](repeating: 0, count: h * bytesPerRow)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let img = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        guard let cg = img.cgImage else { return buffer }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        buffer.withUnsafeMutableBytes { raw in
            guard let ptr = raw.baseAddress,
                  let ctx = CGContext(
                    data: ptr,
                    width: w,
                    height: h,
                    bitsPerComponent: 8,
                    bytesPerRow: bytesPerRow,
                    space: colorSpace,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else { return }
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
        return buffer
    }

    static func differingPixelCount(_ a: [UInt8], _ b: [UInt8]) -> Int {
        guard a.count == b.count else { return max(a.count, b.count) / 4 }
        var diff = 0
        var i = 0
        while i + 3 < a.count {
            if a[i] != b[i] || a[i + 1] != b[i + 1] || a[i + 2] != b[i + 2] {
                diff += 1
            }
            i += 4
        }
        return diff
    }
}

/// Measures peak synchronous main-thread stall in milliseconds while an async workload runs.
private nonisolated final class MainThreadLagProbe: Sendable {
    private let state = Mutex<(running: Bool, maxLagMs: Double)>((false, 0))

    func start() {
        state.withLock { $0 = (true, 0) }
        DispatchQueue.global(qos: .userInteractive).async { [weak self] in
            while let self, self.state.withLock({ $0.running }) {
                let sent = ContinuousClock.now
                let sem = DispatchSemaphore(value: 0)
                DispatchQueue.main.async {
                    let lag = ContinuousClock.now - sent
                    let ms = Double(lag.components.seconds) * 1000.0 + Double(lag.components.attoseconds) / 1e15
                    self.state.withLock { s in
                        if ms > s.maxLagMs { s.maxLagMs = ms }
                    }
                    sem.signal()
                }
                _ = sem.wait(timeout: .now() + 2)
                Thread.sleep(forTimeInterval: 0.004)
            }
        }
    }

    func stop() -> Double {
        state.withLock { s in
            s.running = false
            return s.maxLagMs
        }
    }
}

private func elapsedMs(since start: ContinuousClock.Instant) -> Double {
    let d = ContinuousClock.now - start
    return Double(d.components.seconds) * 1000.0 + Double(d.components.attoseconds) / 1e15
}

// MARK: - Lane F Proof Suite

@Suite(.serialized)
@MainActor struct OpenClawUIPerfProofTests {

    // MARK: I-14 (IP-3, P0) — OpenClawUsageEnhancements

    @Test func i14_usageExportIsLazyAndReloadCancelsPriorFlight() async throws {
        let client = LaneFPerfClient()
        let baseTs = 1_750_000_000.0
        var sessionRows: [JSONValue] = []
        sessionRows.reserveCapacity(1_000)
        for i in 0..<1_000 {
            let dayIdx = i % 365
            let dateStr = String(format: "2026-%02d-%02d", (dayIdx / 28) % 12 + 1, (dayIdx % 28) + 1)
            sessionRows.append(.object([
                "key": .string("agent:otto:sess-\(i)"),
                "label": .string(i == 42 ? "Needle Target Session" : "Regular Session \(i)"),
                "agentId": .string(i % 2 == 0 ? "otto" : "wren"),
                "model": .string(i % 3 == 0 ? "example-large" : "example-fast"),
                "modelProvider": .string("example"),
                "channel": .string(i % 2 == 0 ? "web" : "slack"),
                "updatedAt": .number((baseTs - Double(i) * 60) * 1000),
                "usage": .object([
                    "totalTokens": .number(Double(1000 + i)),
                    "totalCost": .number(Double(i) * 0.001),
                    "durationMs": .number(15_000),
                    "messageCounts": .object(["total": .number(10), "errors": .number(i % 20 == 0 ? 1 : 0)]),
                    "activityDates": .array([.string(dateStr)]),
                ]),
            ]))
        }
        var dailyRows: [JSONValue] = []
        dailyRows.reserveCapacity(365)
        for d in 0..<365 {
            let dateStr = String(format: "2026-%02d-%02d", (d / 28) % 12 + 1, (d % 28) + 1)
            dailyRows.append(.object([
                "date": .string(dateStr),
                "input": .number(500),
                "output": .number(500),
                "totalTokens": .number(1000),
                "totalCost": .number(0.1),
            ]))
        }
        let bigResponse: JSONValue = .object([
            "totals": .object(["totalTokens": .number(1_500_000), "totalCost": .number(50.0)]),
            "costDaily": .array(dailyRows),
            "aggregates": .object(["daily": .array(dailyRows), "sessionCount": .number(1000)]),
            "sessions": .array(sessionRows),
        ])
        client.on("sessions.usage") { _ in bigResponse }
        client.on("usage.status") { _ in .object(["providers": .array([]), "refreshing": .bool(false)]) }

        let model = OpenClawUsageExtraModel(client: client, pinScope: "perf-\(UUID().uuidString)")
        await model.loadAll()
        #expect(model.sessions.count == 1_000)

        // 1. Reading exportMenu items (`sessionsCSV` / `jsonExport`) MUST NOT eagerly subscribe to `filterText`
        //    or capture stale pre-filter rows when `body` evaluates.
        let invalidatedOnFilter = Locked(false)
        let lazyExport: OpenClawUsageExport = withObservationTracking {
            _ = model.jsonExport
            return model.sessionsCSV
        } onChange: {
            invalidatedOnFilter.set(true)
        }
        model.filterText = "Needle Target"
        let csvLineCount = String(decoding: lazyExport.build(), as: UTF8.self)
            .split(separator: "\n").count
        print("PERF_PROOF [I-14] exportInvalidatedOnFilter=\(invalidatedOnFilter.value) lazyCSVLines=\(csvLineCount) (expected false, 2)")
        #expect(!invalidatedOnFilter.value, "I-14: sessionsCSV/jsonExport eagerly read filteredSessions in body, invalidating RangeCard on every filter keystroke")
        #expect(csvLineCount == 2, "I-14: sessionsCSV eagerly captured 1,000 rows instead of building lazily (got \(csvLineCount) lines)")

        // 2. Rapidly calling pickRange/reload MUST cancel prior in-flight `sessions.usage` request.
        let firstStarted = Locked(false)
        let firstCancelled = Locked(false)
        let callIndex = Locked(0)
        client.on("sessions.usage") { _ in
            let idx = callIndex.mutate { c -> Int in c += 1; return c }
            if idx == 1 {
                firstStarted.set(true)
                return try await withTaskCancellationHandler {
                    try await Task.sleep(for: .seconds(5))
                    return bigResponse
                } onCancel: {
                    firstCancelled.set(true)
                }
            }
            return .object(["totals": .object(["totalTokens": .number(42)]), "sessions": .array([])])
        }
        model.pickRange("7d")
        for _ in 0..<40 where !firstStarted.value { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(firstStarted.value)
        model.pickRange("90d")
        for _ in 0..<40 where !firstCancelled.value { try? await Task.sleep(for: .milliseconds(10)) }
        print("PERF_PROOF [I-14] reloadCancelledPriorFlight=\(firstCancelled.value)")
        #expect(firstCancelled.value, "I-14: reload() did not cancel prior in-flight sessions.usage task")
    }

    // MARK: I-15 (IP-8 / OC-2, P0) — OpenClawDashboardsView + OpenClawWebSurface

    @Test func i15_dashboardsBoundedPreviewsRetainCacheAndCoalesceTickets() async throws {
        let client = LaneFPerfClient()
        let fixedUpdatedAt = 1_750_000_000_000.0
        let sessionItems: [JSONValue] = (0..<20).map { i in
            .object([
                "key": .string("agent:wren:board-\(i)"),
                "displayName": .string("Board \(i)"),
                "updatedAt": .number(fixedUpdatedAt),
            ])
        }
        client.on("sessions.list") { _ in .object(["sessions": .array(sessionItems), "hasMore": .bool(false)]) }
        client.on("board.get") { params in
            try await Task.sleep(for: .milliseconds(60))
            let key = params["sessionKey"]?.string ?? "unknown"
            return .object([
                "sessionKey": .string(key),
                "revision": .number(1),
                "tabs": .array([]),
                "widgets": .array([.object(["name": .string("summary"), "title": .string("Summary \(key)")])]),
            ])
        }

        let model = OpenClawDashboardsModel(client: client, account: client.account)
        await model.load()
        #expect(model.sessions.count == 20)

        // 1. Trigger all 20 preview loads simultaneously (as OCGrid cards do on iPad/fast scroll).
        client.resetMetrics()
        await withChildTasks(of: Void.self) { group in
            for session in model.sessions {
                group.addTask { @MainActor in
                    await model.loadPreview(for: session)
                }
            }
        }
        let peakPreviewConcurrency = client.maxConcurrent(for: "board.get")
        print("PERF_PROOF [I-15] peakPreviewConcurrency=\(peakPreviewConcurrency) previewsLoaded=\(model.previews.count)")
        #expect(model.previews.count == 20)
        #expect(peakPreviewConcurrency <= 3, "I-15: unbounded preview fan-out reached \(peakPreviewConcurrency) concurrent board.get RPCs (expected <= 3)")

        // 2. Reappear (`load()` with unchanged `updatedAtMs`): MUST preserve cached previews -> 0 redundant board.get RPCs.
        client.resetMetrics()
        await model.load()
        let retainedCount = model.previews.count
        await withChildTasks(of: Void.self) { group in
            for session in model.sessions {
                group.addTask { @MainActor in
                    await model.loadPreview(for: session)
                }
            }
        }
        let redundantReads = client.callCount("board.get")
        print("PERF_PROOF [I-15] retainedPreviewsOnReappear=\(retainedCount) redundantBoardGets=\(redundantReads)")
        #expect(retainedCount == 20, "I-15: load() wiped \(20 - retainedCount) unchanged cached previews on reappear")
        #expect(redundantReads == 0, "I-15: reappear re-fetched \(redundantReads) unchanged previews")

        // 3. 6 widgets expiring ticket TTL simultaneously -> singleflight coalesces to 1 `board.get`.
        model.selectedSessionKey = "agent:wren:board-0"
        client.resetMetrics()
        await withChildTasks(of: Void.self) { group in
            for _ in 0..<6 {
                group.addTask { @MainActor in
                    await model.loadBoard(sessionKey: "agent:wren:board-0")
                }
            }
        }
        let ticketRefreshCalls = client.callCount("board.get")
        print("PERF_PROOF [I-15] simultaneousTicketRefreshBoardGets=\(ticketRefreshCalls) (expected 1)")
        #expect(ticketRefreshCalls == 1, "I-15: 6 widgets triggered \(ticketRefreshCalls) duplicate board.get calls instead of 1 singleflight")
    }

    @Test func i15_widgetFetchDoesNotBlockOnUnreachableSandboxProbe() async throws {
        let htmlServer = try LaneFLoopbackServer(mode: .httpOK("<!doctype html><html><body>ready</body></html>"))
        defer { htmlServer.stop() }
        let blackholeSandbox = try LaneFLoopbackServer(mode: .blackhole)
        defer { blackholeSandbox.stop() }

        let client = LaneFPerfClient(baseURL: htmlServer.baseURL)
        let descriptor = OpenClawWidgetDescriptor(
            sessionKey: "agent:wren:board-0",
            name: "chart",
            title: "Sales Chart",
            revision: 1,
            viewGeneration: "g1",
            viewTicket: "demo-ticket",
            viewTicketTtlMs: 60_000,
            frameUrl: "/widget.html",
            sandboxUrl: "/sandbox/index.html",
            sandboxOrigin: nil,
            sandboxPort: Int(blackholeSandbox.port),
            declaredSummary: []
        )
        let start = ContinuousClock.now
        let view = OpenClawWidgetSurfaceView(
            client: client,
            account: client.account,
            descriptor: descriptor,
            onNeedsTicketRefresh: {}
        )
        let hosted = try #require(HostedTestWindow(view))
        defer { hosted.tearDown() }

        var arrivedMs: Double?
        for _ in 0..<70 {
            if !htmlServer.receivedPaths.isEmpty {
                arrivedMs = elapsedMs(since: start)
                break
            }
            try? await Task.sleep(for: .milliseconds(50))
        }
        let ms = arrivedMs ?? elapsedMs(since: start)
        print("PERF_PROOF [I-15] widgetHTMLGetLatencyMs=\(Int(ms)) (expected < 1000ms, blocked ~2500ms on main)")
        #expect(arrivedMs != nil, "Widget HTML GET never arrived")
        #expect(ms < 1_000, "I-15: widget HTML GET blocked \(Int(ms))ms behind 2.5s sandbox HEAD probe")

        // Verify switching to a same-origin descriptor cancels the in-flight blackholed probe
        // so the stale 2.5s timeout never clobbers `sandboxUnreachableNote` (which would insert the banner and shift WKWebView down).
        let updatedDescriptor = OpenClawWidgetDescriptor(
            sessionKey: "agent:wren:board-0",
            name: "chart",
            title: "Sales Chart",
            revision: 2,
            viewGeneration: "g2",
            viewTicket: "demo-ticket",
            viewTicketTtlMs: 60_000,
            frameUrl: "/widget-v2.html",
            sandboxUrl: nil,
            sandboxOrigin: nil,
            sandboxPort: nil,
            declaredSummary: []
        )
        hosted.host.rootView = OpenClawWidgetSurfaceView(
            client: client,
            account: client.account,
            descriptor: updatedDescriptor,
            onNeedsTicketRefresh: {}
        )
        for _ in 0..<40 {
            if htmlServer.receivedPaths.contains("/widget-v2.html") { break }
            try? await Task.sleep(for: .milliseconds(25))
        }
        try? await Task.sleep(for: .milliseconds(150))
        hosted.window.layoutIfNeeded()

        func findWKWebView(in view: UIView) -> WKWebView? {
            if let wk = view as? WKWebView { return wk }
            for sub in view.subviews {
                if let found = findWKWebView(in: sub) { return found }
            }
            return nil
        }

        let wkBefore = try #require(findWKWebView(in: hosted.window), "Expected WKWebView after updated widget load")
        let minYBefore = wkBefore.convert(wkBefore.bounds, to: hosted.window).minY

        // Wait past the original 2.5s HEAD probe timeout to ensure no orphaned probe fires late.
        try? await Task.sleep(for: .milliseconds(2_800))
        hosted.window.layoutIfNeeded()
        let wkAfter = try #require(findWKWebView(in: hosted.window), "Expected WKWebView still mounted")
        let minYAfter = wkAfter.convert(wkAfter.bounds, to: hosted.window).minY
        let bannerShift = minYAfter - minYBefore
        print("PERF_PROOF [I-15] staleProbeBannerShiftPt=\(String(format: "%.1f", bannerShift)) (expected < 1pt)")
        #expect(bannerShift < 1.0, "I-15: stale blackholed sandbox probe clobbered sandboxUnreachableNote after descriptor switch (WKWebView shifted by \(bannerShift)pt)")
    }

    // MARK: I-16 (IP-7 / OC-1, OC-3, OC-4, P0) — Debug/Live, Pollers & HostStats, Editors

    @Test func i16_debugLiveParallelLoadsAndBackgroundPause() async throws {
        // 1. Debug `refreshLanesAndVitals()` & Live `loadAll()` parallelism
        let client = LaneFPerfClient()
        client.setDefaultDelayMs(60)
        client.on("diagnostics.lanes") { _ in .object(["totalQueued": .number(0), "activeTasks": .number(1), "lanes": .array([])]) }
        client.on("last-heartbeat") { _ in .object(["status": .string("ok"), "durationMs": .number(5)]) }
        client.on("system-presence") { _ in .array([]) }
        client.on("terminal.list") { _ in .object(["sessions": .array([])]) }
        client.on("browser.request") { _ in .object(["running": .bool(false)]) }
        client.on("node.list") { _ in .object(["nodes": .array([])]) }
        client.on("environments.list") { _ in .object(["environments": .array([])]) }
        client.on("computer.status") { _ in .object(["available": .bool(true)]) }

        let debugModel = OpenClawDebugModel(client: client, account: client.account)
        client.resetMetrics()
        let lanesStart = ContinuousClock.now
        await debugModel.refreshLanesAndVitals()
        let lanesMs = elapsedMs(since: lanesStart)
        let lanesConc = client.maxConcurrent
        print("PERF_PROOF [I-16] debugLanesMs=\(Int(lanesMs)) maxConcurrent=\(lanesConc)")
        #expect(lanesConc >= 2 && lanesMs < 150, "I-16: refreshLanesAndVitals ran sequentially (\(Int(lanesMs))ms, maxConc=\(lanesConc))")

        let liveModel = OpenClawLiveWorkspaceModel(client: client, account: client.account)
        client.resetMetrics()
        let liveStart = ContinuousClock.now
        await liveModel.loadAll()
        let liveMs = elapsedMs(since: liveStart)
        let liveCalls = client.recordedCalls.count
        print("PERF_PROOF [I-16] liveLoadAllMs=\(Int(liveMs)) calls=\(liveCalls) maxConcurrent=\(client.maxConcurrent)")
        #expect(liveMs < 160, "I-16: OpenClawLiveWorkspaceModel.loadAll() ran 5 RPCs sequentially (\(Int(liveMs))ms, \(liveCalls) calls)")

        // 2. OpenClawDebugView Logs tab MUST NOT poll `logs.tail` while `.background`
        let bgClient = LaneFPerfClient()
        bgClient.on("logs.tail") { _ in .object(["file": .string("gw.log"), "cursor": .number(1), "lines": .array([])]) }
        let bgDebug = OpenClawDebugModel(client: bgClient, account: bgClient.account)
        bgDebug.tab = .logs
        bgClient.resetMetrics()
        let debugWindow = try #require(HostedTestWindow(OpenClawDebugView(model: bgDebug).environment(\.scenePhase, .background)))
        defer { debugWindow.tearDown() }
        try? await Task.sleep(for: .milliseconds(2_300))
        let bgLogPolls = bgClient.callCount("logs.tail")
        print("PERF_PROOF [I-16] debugBgLogPolls=\(bgLogPolls) (expected 0)")
        #expect(bgLogPolls == 0, "I-16: OpenClawDebugView polled logs.tail \(bgLogPolls)x while scenePhase == .background")

        // 3. OpenClawLiveWorkspaceView MUST call `pauseBrowser()` when entering `.background`
        let wsServer = try LaneFLoopbackServer(mode: .wsKeepOpen)
        defer { wsServer.stop() }
        let browserClient = LaneFPerfClient(baseURL: wsServer.baseURL)
        browserClient.on("browser.request") { params in
            let path = params["path"]?.string ?? ""
            if path == "/" { return .object(["running": .bool(true)]) }
            if path == "/tabs" { return .object(["tabs": .array([.object(["targetId": .string("t1"), "title": .string("Demo"), "url": .string("https://example.com")])])]) }
            if path == "/screencast" { return .object(["wsPath": .string("/ws-cast")]) }
            return .object(["ok": .bool(true)])
        }
        let liveBgModel = OpenClawLiveWorkspaceModel(client: browserClient, account: browserClient.account)
        liveBgModel.handshake = browserClient.openClawHandshake
        liveBgModel.tab = .browser
        let browserCtrl = liveBgModel.ensureBrowser()
        let stage = BrowserStageView(frame: CGRect(x: 0, y: 0, width: 320, height: 200))
        browserCtrl.bindStage(stage)
        defer { browserCtrl.stop() }
        await browserCtrl.start()
        for _ in 0..<30 where !browserCtrl.streaming { try? await Task.sleep(for: .milliseconds(25)) }
        try #require(browserCtrl.streaming, "setup: browser MJPEG stream active before backgrounding")

        let liveWindow = try #require(HostedTestWindow(OpenClawLiveWorkspaceView(model: liveBgModel).environment(\.scenePhase, .active)))
        defer { liveWindow.tearDown() }
        try? await Task.sleep(for: .milliseconds(50))
        liveWindow.host.rootView = OpenClawLiveWorkspaceView(model: liveBgModel).environment(\.scenePhase, .background)
        try? await Task.sleep(for: .milliseconds(150))
        let stillStreaming = browserCtrl.streaming
        print("PERF_PROOF [I-16] browserStillStreamingInBackground=\(stillStreaming) (expected false)")
        #expect(!stillStreaming, "I-16: OpenClawLiveWorkspaceView left browser MJPEG stream active in .background")
    }

    @Test func i16_pollingPauseHostStatsCoalescingAndSetupExpiry() async throws {
        // 1. Systems `loadSystemsAndBackups()` parallelism & `node.hostStats` storm without `backup.status`
        let sysClient = LaneFPerfClient()
        sysClient.setDefaultDelayMs(60)
        sysClient.on("system.info") { _ in .object(["machineName": .string("demo-host"), "memoryTotalBytes": .number(16_000_000_000), "memoryFreeBytes": .number(8_000_000_000)]) }
        sysClient.on("node.list") { _ in .object(["nodes": .array([.object(["nodeId": .string("node-1"), "displayName": .string("Mac Mini"), "connected": .bool(true)])])]) }
        sysClient.on("backup.status") { _ in .object(["targets": .array([]), "schedules": .array([]), "locations": .array([])]) }
        sysClient.on("storage.locations.list") { _ in .object(["locations": .array([])]) }

        let sysModel = OpenClawSystemsWorktreesModel(client: sysClient, account: sysClient.account)
        sysClient.resetMetrics()
        let sysStart = ContinuousClock.now
        await sysModel.loadSystemsAndBackups()
        let sysMs = elapsedMs(since: sysStart)
        let sysConc = sysClient.maxConcurrent
        print("PERF_PROOF [I-16] loadSystemsAndBackupsMs=\(Int(sysMs)) maxConcurrent=\(sysConc)")
        #expect(sysConc >= 2 && sysMs < 180, "I-16: loadSystemsAndBackups ran 4 RPCs sequentially (\(Int(sysMs))ms, maxConc=\(sysConc))")

        sysClient.setDefaultDelayMs(0)
        let sysWindow = try #require(HostedTestWindow(OpenClawSystemsWorktreesView(model: sysModel)))
        defer { sysWindow.tearDown() }
        try? await Task.sleep(for: .milliseconds(80))
        sysClient.resetMetrics()
        for i in 0..<10 {
            sysClient.emitOpenClawEvent(name: "node.hostStats", payload: .object([
                "nodeId": .string("node-1"),
                "hostStats": .object(["cpuPercent": .number(Double(10 + i)), "memoryTotalBytes": .number(8_000_000_000), "memoryFreeBytes": .number(4_000_000_000)]),
            ]))
            try? await Task.sleep(for: .milliseconds(15))
        }
        try? await Task.sleep(for: .milliseconds(700))
        let backupStormCalls = sysClient.callCount("backup.status")
        print("PERF_PROOF [I-16] systemsHostStatsBackupCalls=\(backupStormCalls) (expected 0)")
        #expect(backupStormCalls == 0, "I-16: 10 node.hostStats heartbeats triggered \(backupStormCalls) redundant backup.status RPCs")

        // 2. GatewayControl `node.hostStats` storm + background poller pause
        let gwClient = LaneFPerfClient()
        gwClient.on("node.list") { _ in .object(["nodes": .array([.object(["nodeId": .string("node-1"), "displayName": .string("Mac Mini"), "connected": .bool(true)])])]) }
        gwClient.on("device.pair.list") { _ in .object(["pending": .array([]), "paired": .array([])]) }
        gwClient.on("node.pair.list") { _ in .object(["pending": .array([])]) }
        gwClient.on("system-presence") { _ in .array([]) }
        gwClient.on("last-heartbeat") { _ in .object(["status": .string("ok")]) }

        let gwDevices = OpenClawGatewayControlModel(client: gwClient, account: gwClient.account, initialTab: .devices)
        let gwDevWin = try #require(HostedTestWindow(OpenClawGatewayControlView(model: gwDevices)))
        defer { gwDevWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(120))
        gwClient.resetMetrics()
        for i in 0..<10 {
            gwClient.emitOpenClawEvent(name: "node.hostStats", payload: .object([
                "nodeId": .string("node-1"),
                "hostStats": .object(["cpuPercent": .number(Double(20 + i)), "memoryTotalBytes": .number(8_000_000_000), "memoryFreeBytes": .number(4_000_000_000)]),
            ]))
            try? await Task.sleep(for: .milliseconds(15))
        }
        try? await Task.sleep(for: .milliseconds(700))
        let devPairStorm = gwClient.callCount("device.pair.list")
        print("PERF_PROOF [I-16] gwHostStatsDevicePairCalls=\(devPairStorm) (expected 0)")
        #expect(devPairStorm == 0, "I-16: 10 node.hostStats events triggered \(devPairStorm) device.pair.list RPCs")

        let gwStatus = OpenClawGatewayControlModel(client: gwClient, account: gwClient.account, initialTab: .status)
        gwStatus.pingMonitorActive = true
        gwClient.resetMetrics()
        let gwBgWin = try #require(HostedTestWindow(OpenClawGatewayControlView(model: gwStatus).environment(\.scenePhase, .background)))
        defer { gwBgWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(2_200))
        let bgPings = gwClient.callCount("last-heartbeat")
        print("PERF_PROOF [I-16] gwBgHeartbeatPolls=\(bgPings) (expected 0)")
        #expect(bgPings == 0, "I-16: GatewayControl fired \(bgPings) last-heartbeat polls while .background")

        // 3. SetupCodeSheet stops polling once expired
        let setupClient = LaneFPerfClient()
        setupClient.on("device.pair.setupStatus") { _ in .object(["status": .string("pending")]) }
        let setupModel = OpenClawGatewayControlModel(client: setupClient, account: setupClient.account)
        setupModel.generatedSetupId = "setup-expired-1"
        setupModel.setupExpiresAtMs = Int((Date().timeIntervalSince1970 - 60) * 1000)
        setupClient.resetMetrics()
        let setupWin = try #require(HostedTestWindow(OpenClawSetupCodeSheet(model: setupModel)))
        defer { setupWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(3_300))
        let expiredPolls = setupClient.callCount("device.pair.setupStatus")
        print("PERF_PROOF [I-16] setupCodeExpiredPolls=\(expiredPolls) (expected 0)")
        #expect(expiredPolls == 0, "I-16: OpenClawSetupCodeSheet polled setupStatus \(expiredPolls)x after expiry")
    }

    @Test func i16_configEditorPendingChangesAvoidsFullReparseStorm() async throws {
        let client = LaneFPerfClient()
        // Build a ~100 KB JSON5 config with 900 nested keys
        var sections: [String] = []
        for s in 0..<30 {
            var entries: [String] = []
            for k in 0..<30 {
                entries.append("    \"key_\(k)\": \"value_\(s)_\(k)_padding_for_realistic_gateway_config_size\"")
            }
            sections.append("  \"section_\(s)\": {\n" + entries.joined(separator: ",\n") + "\n  }")
        }
        let bigRaw = "{\n" + sections.joined(separator: ",\n") + "\n}\n"
        client.on("config.get") { _ in
            .object([
                "exists": .bool(true),
                "valid": .bool(true),
                "hash": .string("cfg-hash-1"),
                "raw": .string(bigRaw),
                "sourceConfig": .object([:]),
            ])
        }
        client.on("config.schema") { _ in .object(["schema": .object(["properties": .object([:])]), "uiHints": .object([:])]) }

        let model = OpenClawConfigModel(client: client, account: client.account)
        await model.load()
        #expect(model.rawText.utf8.count > 50_000)

        let start = ContinuousClock.now
        var lastCount = 0
        for i in 0..<30 {
            model.rawText = bigRaw.replacingOccurrences(of: "value_0_0_padding", with: "edited_\(i)_padding")
            lastCount = model.pendingChanges?.count ?? -1
            _ = model.redactedCount
        }
        let ms = elapsedMs(since: start)
        print("PERF_PROOF [I-16] config30EditsPendingChangesMs=\(Int(ms)) diffCount=\(lastCount) (expected < 100ms)")
        #expect(lastCount == 1)
        #expect(ms < 100, "I-16: 30 rawText edits + pendingChanges took \(Int(ms))ms synchronously on @MainActor (expected < 100ms)")
    }

    // MARK: I-26 (OC-9, P1) — OpenClaw Off-Main Codecs & Lazy Raw JSON

    @Test func i26_openClawOffMainCodecsAndLazyRawJSON() async throws {
        let client = LaneFPerfClient()
        // 1. RunInspector must NOT eagerly pretty-print rawJSON while showRawJSON == false
        var bigDecisions: [JSONValue] = []
        for i in 0..<80 {
            bigDecisions.append(.object([
                "id": .string("d-\(i)"),
                "title": .string("Decision \(i)"),
                "outcome": .string("allow"),
                "summary": .string(String(repeating: "detail ", count: 20)),
            ]))
        }
        let decisions = bigDecisions
        client.on("audit.run.inspect") { _ in
            .object([
                "run": .object(["status": .string("ok"), "toolName": .string("exec")]),
                "decisionDisplays": .array(decisions),
            ])
        }
        let inspector = OpenClawRunInspectorModel(client: client, runId: "run-demo-1")
        #expect(inspector.showRawJSON == false)
        await inspector.inspect()
        let eagerRawLen = inspector.rawJSON.count
        print("PERF_PROOF [I-26] runInspectorEagerRawJSONLen=\(eagerRawLen) (expected 0 when showRawJSON == false)")
        #expect(eagerRawLen == 0, "I-26: RunInspector eagerly formatted \(eagerRawLen) bytes of rawJSON while showRawJSON == false")

        // 2. Channels parseChannelRows must NOT eagerly JSONSerialization-pretty-print unused AccountRow.rawJSON
        client.on("channels.status") { _ in
            .object([
                "channelOrder": .array([.string("telegram")]),
                "channelAccounts": .object([
                    "telegram": .array([
                        .object(["accountId": .string("acct-1"), "name": .string("Demo Bot"), "configured": .bool(true), "running": .bool(true)]),
                    ]),
                ]),
            ])
        }
        client.on("channels.pairing.list") { _ in .object(["requests": .array([])]) }
        let chModel = OpenClawChannelsModel(client: client, account: client.account)
        await chModel.load(probe: false)
        let chRawJSON = chModel.channels.first?.accounts.first?.rawJSON
        print("PERF_PROOF [I-26] channelAccountEagerRawJSONNil=\(chRawJSON == nil)")
        #expect(chRawJSON == nil, "I-26: OpenClawChannelsModel eagerly serialized unused AccountRow.rawJSON on @MainActor")

        // 3. 12 MiB terminal upload base64 + 2048px avatar resize/encode must NOT block @MainActor
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("lane-f-upload-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }
        let bigFile = tmpDir.appendingPathComponent("payload.bin")
        try Data(repeating: 0xAB, count: 12 * 1024 * 1024).write(to: bigFile)

        // Generate a 2048x2048 PNG on a background thread so fixture prep doesn't pollute measurement
        let avatarPNG: Data = await Task.detached {
            let fmt = UIGraphicsImageRendererFormat()
            fmt.scale = 1
            let r = UIGraphicsImageRenderer(size: CGSize(width: 2048, height: 2048), format: fmt)
            let img = r.image { ctx in
                UIColor.systemTeal.setFill()
                ctx.fill(CGRect(x: 0, y: 0, width: 2048, height: 2048))
            }
            return img.pngData() ?? Data()
        }.value

        client.on("terminal.attach") { _ in .object(["ok": .bool(true)]) }
        client.on("terminal.upload") { _ in .object(["path": .string("/tmp/payload.bin")]) }
        client.on("users.setAvatar") { _ in .object(["ok": .bool(true)]) }

        let termModel = OpenClawTerminalSessionModel(client: client, sessionId: "term-1", title: "Demo")
        defer { termModel.stop() }
        await termModel.startAndAttach()

        let profModel = OpenClawProfileActivityModel(client: client, account: client.account, bots: [])
        profModel.profileId = "prof-1"

        let probe = MainThreadLagProbe()
        probe.start()
        try? await Task.sleep(for: .milliseconds(20))
        await profModel.uploadAvatar(imageData: avatarPNG)
        await termModel.uploadFiles([bigFile])
        let maxLagMs = probe.stop()
        print("PERF_PROOF [I-26] mainThreadMaxLagMs=\(Int(maxLagMs)) (expected < 45ms; blocks MainActor on main)")
        #expect(profModel.hasAvatar == true)
        #expect(client.callCount("terminal.upload") == 1)
        #expect(maxLagMs < 45, "I-26: 12 MiB terminal base64 + 2048px avatar resize blocked @MainActor for \(Int(maxLagMs))ms")
    }

    // MARK: I-31 (OC-10, P1) — OpenClaw 1 Hz TimelineViews in Background

    @Test func i31_openClawCountdownTimelinePausesInBackground() async throws {
        let client = LaneFPerfClient()
        let expiresSoonMs = (Date().timeIntervalSince1970 + 45) * 1000

        // 1. OpenClawExecApprovalsView ApprovalsPendingCard countdown in .background vs .active
        let approvalsModel = OpenClawExecApprovalsModel(client: client, account: client.account)
        approvalsModel.tab = .pending
        approvalsModel.pendingItems = [
            .init(
                id: "appr-1",
                kind: "exec",
                title: "ls -la",
                detail: "",
                agentId: "otto",
                severity: nil,
                scopeSummary: nil,
                expiresAtMs: expiresSoonMs,
                allowedDecisions: ["allow-once"],
                sessionKey: "main",
                cwd: "/tmp"
            ),
        ]
        let apprWin = try #require(HostedTestWindow(OpenClawExecApprovalsView(model: approvalsModel).environment(\.scenePhase, .background)))
        defer { apprWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(250))
        let apprSnap1 = apprWin.captureRGBA()
        try? await Task.sleep(for: .milliseconds(2_200))
        let apprSnap2 = apprWin.captureRGBA()
        let apprBgDiffPixels = HostedTestWindow<AnyView>.differingPixelCount(apprSnap1, apprSnap2)
        // Verify foreground resume still ticks when active
        apprWin.host.rootView = OpenClawExecApprovalsView(model: approvalsModel).environment(\.scenePhase, .active)
        try? await Task.sleep(for: .milliseconds(150))
        let apprActive1 = apprWin.captureRGBA()
        try? await Task.sleep(for: .milliseconds(1_350))
        let apprActive2 = apprWin.captureRGBA()
        let apprActiveDiffPixels = HostedTestWindow<AnyView>.differingPixelCount(apprActive1, apprActive2)
        print("PERF_PROOF [I-31] approvalsCountdown bgDiffPixels=\(apprBgDiffPixels) (expected 0) activeDiffPixels=\(apprActiveDiffPixels) (expected > 0)")
        #expect(apprActiveDiffPixels > 0, "setup/resume: ApprovalsPendingCard countdown must tick when scenePhase == .active")
        #expect(apprBgDiffPixels == 0, "I-31: ApprovalsPendingCard 1Hz TimelineView redrew \(apprBgDiffPixels) pixels in .background")

        // 2. OpenClawQuestionsView QuestionTimeChip countdown in .background vs .active
        let qModel = OpenClawQuestionsModel(client: client, account: client.account)
        let rec = try #require(OpenClawQuestionRecord.parse(.object([
            "id": .string("q-bg-1"),
            "title": .string("Pick a color"),
            "expiresAtMs": .number(expiresSoonMs),
            "questions": .array([.object(["questionId": .string("s1"), "question": .string("Color?")])]),
        ])))
        qModel.records = [rec]
        let qWin = try #require(HostedTestWindow(OpenClawQuestionsView(model: qModel).environment(\.scenePhase, .background)))
        defer { qWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(250))
        let qSnap1 = qWin.captureRGBA()
        try? await Task.sleep(for: .milliseconds(2_200))
        let qSnap2 = qWin.captureRGBA()
        let qBgDiffPixels = HostedTestWindow<AnyView>.differingPixelCount(qSnap1, qSnap2)
        qWin.host.rootView = OpenClawQuestionsView(model: qModel).environment(\.scenePhase, .active)
        try? await Task.sleep(for: .milliseconds(150))
        let qActive1 = qWin.captureRGBA()
        try? await Task.sleep(for: .milliseconds(1_350))
        let qActive2 = qWin.captureRGBA()
        let qActiveDiffPixels = HostedTestWindow<AnyView>.differingPixelCount(qActive1, qActive2)
        print("PERF_PROOF [I-31] questionCountdown bgDiffPixels=\(qBgDiffPixels) (expected 0) activeDiffPixels=\(qActiveDiffPixels) (expected > 0)")
        #expect(qActiveDiffPixels > 0, "setup/resume: QuestionTimeChip countdown must tick when scenePhase == .active")
        #expect(qBgDiffPixels == 0, "I-31: QuestionTimeChip 1Hz TimelineView redrew \(qBgDiffPixels) pixels in .background")
    }

    // MARK: I-32 (IP-12 + IP-14 / OC-5, OC-6, OC-8, P1) — Parallel Loads, Progressive Paint & Diff Race

    @Test func i32_parallelWaterfallsAcrossOpenClawScreens() async throws {
        let client = LaneFPerfClient()
        client.setDefaultDelayMs(60)
        // Common stub payloads for all 13 screens
        client.on("agents.list") { _ in .object(["defaultId": .string("otto"), "agents": .array([.object(["id": .string("otto"), "name": .string("Otto")])])]) }
        client.on("node.list") { _ in .object(["nodes": .array([])]) }
        client.on("config.get") { _ in .object(["exists": .bool(true), "valid": .bool(true), "hash": .string("h1"), "sourceConfig": .object(["plugins": .object(["slots": .object(["memory": .string("memory-core")])])])]) }
        client.on("exec.approval.list") { _ in .object(["items": .array([])]) }
        client.on("plugin.approval.list") { _ in .object(["items": .array([])]) }
        client.on("openclaw.approval.list") { _ in .object(["items": .array([])]) }
        client.on("exec.approvals.get") { _ in .object(["exists": .bool(true), "hash": .string("eh1"), "file": .object(["version": .number(1)])]) }
        client.on("exec.approval.grants.list") { _ in .object(["grants": .array([])]) }
        client.on("approval.history") { _ in .object(["items": .array([])]) }
        client.on("users.self") { _ in .object(["profile": .object(["id": .string("u1"), "displayName": .string("Otto")])]) }
        client.on("users.prefs.get") { _ in .object(["entries": .object([:])]) }
        client.on("users.personalFile.get") { _ in .object(["content": .string("")]) }
        client.on("users.github.status") { _ in .object([:]) }
        client.on("tools.github.status") { _ in .object([:]) }
        client.on("users.listModelAccounts") { _ in .object(["accounts": .array([])]) }
        client.on("sessions.list") { _ in .object(["sessions": .array([.object(["key": .string("agent:otto:main"), "agentId": .string("otto")])])]) }
        client.on("artifacts.list") { _ in .object(["artifacts": .array([])]) }
        client.on("skills.status") { _ in .object(["skills": .array([])]) }
        client.on("skills.securityVerdicts") { _ in .object(["items": .array([])]) }
        client.on("skills.curator.status") { _ in .object(["counts": .object([:])]) }
        client.on("skills.library.list") { _ in .object(["entries": .array([])]) }
        client.on("tools.catalog") { _ in .object(["agentId": .string("otto"), "groups": .array([])]) }
        client.on("tts.status") { _ in .object(["providerStates": .array([])]) }
        client.on("talk.catalog") { _ in .object(["modes": .array([]), "realtime": .object(["providers": .array([])])]) }
        client.on("talk.config") { _ in .object(["config": .object([:])]) }
        client.on("talk.voice.get") { _ in .object(["voice": .string("alloy")]) }
        client.on("voicewake.get") { _ in .object(["triggers": .array([])]) }
        client.on("voicewake.routing.get") { _ in .object(["config": .object([:])]) }
        client.on("models.authStatus") { _ in .object(["providers": .array([.object(["provider": .string("openai"), "status": .string("ok"), "profiles": .array([])])]), "providerCapabilities": .array([])]) }
        client.on("models.list") { _ in .object(["models": .array([.object(["id": .string("gpt-5"), "provider": .string("openai")])])]) }
        client.on("webSearch.status") { _ in .object(["enabled": .bool(true), "providers": .array([])]) }
        client.on("doctor.memory.status") { _ in .object(["agentId": .string("otto")]) }
        client.on("doctor.memory.dreamDiary") { _ in .object(["found": .bool(true), "content": .string("")]) }
        client.on("config.schema.lookup") { _ in .object(["schema": .object(["properties": .object(["dreaming": .object([:])])])]) }
        client.on("plugins.list") { _ in .object(["plugins": .array([])]) }
        client.on("plugins.uiDescriptors") { _ in .object(["controlUiTabs": .array([]), "descriptors": .array([])]) }
        client.on("plugins.catalog.categories") { _ in .object(["categories": .array([])]) }
        client.on("plugins.catalog.browse") { _ in .object(["items": .array([])]) }
        client.on("agents.files.list") { _ in .object(["workspace": .string("/tmp"), "files": .array([])]) }
        client.on("agents.workspace.list") { _ in .object(["entries": .array([]), "totalEntries": .number(0)]) }
        client.on("update.status") { _ in .object(["effectiveChannel": .string("stable")]) }
        client.on("update.runs.list") { _ in .object(["runs": .array([.object(["runId": .string("r1"), "status": .string("ok")])])]) }
        client.on("update.runs.get") { _ in .object(["run": .object(["runId": .string("r1"), "status": .string("ok")])]) }
        client.on("channels.status") { _ in .object(["channelOrder": .array([])]) }
        client.on("channels.pairing.list") { _ in .object(["requests": .array([])]) }
        client.on("skills.proposals.inspect") { _ in .object(["record": .object(["status": .string("pending")]), "content": .string("new")]) }
        client.on("skills.workshop.read") { _ in .object(["content": .string("old")]) }
        client.on("skills.proposals.events.list") { _ in .object(["events": .array([])]) }
        client.on("transcripts.status") { _ in .object(["providers": .array([])]) }
        client.on("transcripts.list") { _ in .object(["sessions": .array([])]) }
        client.on("logbook.status") { _ in .object(["today": .string("2026-12-30")]) }
        client.on("logbook.days") { _ in .object(["days": .array([])]) }
        client.on("logbook.timeline") { _ in .object(["cards": .array([])]) }

        func measure(_ name: String, maxAllowedMs: Double, minConc: Int = 2, _ body: () async -> Void) async {
            client.resetMetrics()
            let t0 = ContinuousClock.now
            await body()
            let ms = elapsedMs(since: t0)
            let conc = client.maxConcurrent
            print("PERF_PROOF [I-32] \(name): ms=\(Int(ms)) maxConc=\(conc) calls=\(client.recordedCalls.count)")
            #expect(conc >= minConc && ms < maxAllowedMs, "I-32 \(name): sequential waterfall ms=\(Int(ms)) (budget <\(Int(maxAllowedMs))), maxConc=\(conc) (expected >=\(minConc))")
        }

        await measure("ExecApprovals", maxAllowedMs: 280, minConc: 3) {
            await OpenClawExecApprovalsModel(client: client, account: client.account).load()
        }
        await measure("Profile", maxAllowedMs: 260, minConc: 3) {
            await OpenClawProfileActivityModel(client: client, account: client.account, bots: []).load()
        }
        await measure("Skills", maxAllowedMs: 260, minConc: 3) {
            await OpenClawSkillsModel(client: client, account: client.account, agentId: "otto").loadAll()
        }
        await measure("VoiceSettings", maxAllowedMs: 220, minConc: 3) {
            await OpenClawVoiceModel(client: client, account: client.account).load()
        }
        await measure("Models", maxAllowedMs: 220, minConc: 3) {
            await OpenClawModelsModel(client: client, account: client.account).load(refresh: false)
        }
        await measure("WebSearch", maxAllowedMs: 180, minConc: 3) {
            await OpenClawWebSearchModel(client: client, account: client.account).load()
        }
        await measure("MemoryWiki", maxAllowedMs: 220, minConc: 2) {
            await OpenClawMemoryWikiModel(client: client, account: client.account, bots: []).loadStatus()
        }
        await measure("Dreaming", maxAllowedMs: 240, minConc: 2) {
            await OpenClawDreamingModel(client: client, account: client.account, bots: []).load()
        }
        await measure("AgentFiles", maxAllowedMs: 220, minConc: 2) {
            await OpenClawAgentFilesModel(client: client, account: client.account, bots: [], initialAgentId: "otto").load()
        }
        await measure("PluginsMCP", maxAllowedMs: 220, minConc: 3) {
            await OpenClawPluginsModel(client: client, account: client.account).reloadEverything()
        }
        await measure("GatewayUpdates", maxAllowedMs: 220, minConc: 2) {
            await OpenClawGatewayControlModel(client: client, account: client.account, initialTab: .updates).loadAll()
        }
        await measure("Channels", maxAllowedMs: 140, minConc: 2) {
            await OpenClawChannelsModel(client: client, account: client.account).load(probe: false)
        }
        await measure("SkillWorkshopInspect", maxAllowedMs: 180, minConc: 2) {
            let prop = OpenClawSkillWorkshopModel.Proposal(
                id: "p1", title: "Update", skillName: "demo", kind: "update", status: "pending",
                description: "", scanState: "passed", revisionHash: "r1", degradedState: nil, updatedAt: nil
            )
            await OpenClawSkillWorkshopModel(client: client, account: client.account, bots: []).inspect(prop)
        }
        await measure("MeetingsLogbook", maxAllowedMs: 220, minConc: 3) {
            await OpenClawMeetingsLogbookModel(client: client, account: client.account).load()
        }
    }

    @Test func i32_overviewProgressivePaintActivityScopedAndQuestionsInstant() async throws {
        // 1. OpenClawOverview.Model publishes `healthy` & `jobs` while `usage.status` is still held
        let ovClient = LaneFPerfClient()
        let usageGate = Locked<CheckedContinuation<JSONValue, Never>?>(nil)
        let usageEntered = Locked(false)
        let soonMs = (Date().timeIntervalSince1970 + 600) * 1000
        ovClient.on("health") { _ in .object(["ok": .bool(true)]) }
        ovClient.on("cron.list") { _ in .object(["jobs": .array([.object(["id": .string("j1"), "name": .string("Digest"), "enabled": .bool(true), "state": .object(["nextRunAtMs": .number(soonMs)])])]), "hasMore": .bool(false)]) }
        ovClient.on("usage.status") { _ in
            usageEntered.set(true)
            return await withCheckedContinuation { cont in usageGate.set(cont) }
        }
        let ovModel = OpenClawOverview.Model()
        let ovTask = Task { await ovModel.load(ovClient) }
        for _ in 0..<40 where !usageEntered.value { try? await Task.sleep(for: .milliseconds(10)) }
        try? await Task.sleep(for: .milliseconds(80))
        let earlyHealthy = ovModel.healthy
        let earlyJobsCount = ovModel.jobs?.count ?? -1
        print("PERF_PROOF [I-32] overviewProgressive healthy=\(String(describing: earlyHealthy)) jobs=\(earlyJobsCount) while usage.status blocked")
        usageGate.mutate { c -> CheckedContinuation<JSONValue, Never>? in defer { c = nil }; return c }?.resume(returning: .object(["providers": .array([])]))
        await ovTask.value
        #expect(earlyHealthy == true, "I-32: OpenClawOverviewModel blocked healthy badge behind slow usage.status")
        #expect(earlyJobsCount == 1, "I-32: OpenClawOverviewModel blocked Next jobs behind slow usage.status")

        // 2. OpenClawActivityModel scopes `load()` and `sessions.changed` to active tab
        let actClient = LaneFPerfClient()
        actClient.on("sessions.list") { _ in .object(["sessions": .array([])]) }
        actClient.on("audit.activity.list") { _ in .object(["events": .array([])]) }
        actClient.on("taskSuggestions.list") { _ in .object(["suggestions": .array([])]) }
        let actModel = OpenClawActivityModel(client: actClient, account: actClient.account)
        actModel.selectedTab = .feed
        actClient.resetMetrics()
        await actModel.load()
        let offTabAuditCalls = actClient.callCount("audit.activity.list")
        let offTabTaskCalls = actClient.callCount("taskSuggestions.list")
        actClient.resetMetrics()
        for _ in 0..<5 {
            await actModel.handleLiveEvent(.init(name: "sessions.changed", payload: .object([:]), seq: nil, receivedAt: Date()))
        }
        let offTabActiveSessionReads = actClient.callCount("sessions.list")
        print("PERF_PROOF [I-32] activityOffTab audit=\(offTabAuditCalls) tasks=\(offTabTaskCalls) sessionsChangedOnFeed=\(offTabActiveSessionReads)")
        #expect(offTabAuditCalls == 0 && offTabTaskCalls == 0, "I-32: ActivityModel.load() eagerly fetched off-tab audit(\(offTabAuditCalls))/tasks(\(offTabTaskCalls)) on .feed")
        #expect(offTabActiveSessionReads == 0, "I-32: ActivityModel ran \(offTabActiveSessionReads) active-session RPCs for sessions.changed while off .live")

        // 3. OpenClawQuestionsModel paints `selected` immediately from `question.list` without waiting on `question.get`
        let qClient = LaneFPerfClient()
        let qGetGate = Locked<CheckedContinuation<JSONValue, Never>?>(nil)
        let qGetEntered = Locked(false)
        let qRecord: JSONValue = .object([
            "id": .string("q-instant-1"),
            "title": .string("Deploy?"),
            "questions": .array([.object(["questionId": .string("s1"), "question": .string("Approve?")])]),
        ])
        qClient.on("question.list") { _ in .object(["questions": .array([qRecord])]) }
        qClient.on("question.get") { _ in
            qGetEntered.set(true)
            return await withCheckedContinuation { cont in qGetGate.set(cont) }
        }
        let qModel = OpenClawQuestionsModel(client: qClient, account: qClient.account)
        let qTask = Task { await qModel.load() }
        for _ in 0..<40 where !qGetEntered.value { try? await Task.sleep(for: .milliseconds(10)) }
        try? await Task.sleep(for: .milliseconds(40))
        let earlySelected = qModel.selected?.id
        print("PERF_PROOF [I-32] questionsEarlySelected=\(earlySelected ?? "nil") while question.get held")
        qGetGate.mutate { c -> CheckedContinuation<JSONValue, Never>? in defer { c = nil }; return c }?.resume(returning: qRecord)
        await qTask.value
        #expect(earlySelected == "q-instant-1", "I-32: OpenClawQuestionsModel blocked initial selected card behind question.get")
    }

    @Test func i32_sessionWorkspaceNoSelfCancelDoubleFetchAndParallelBranches() async throws {
        let client = LaneFPerfClient()
        client.on("sessions.diff") { _ in
            .object([
                "branch": .string("main"),
                "commits": .array([
                    .object(["sha": .string("abc1111"), "subject": .string("First")]),
                    .object(["sha": .string("def2222"), "subject": .string("Second")]),
                ]),
                "files": .array([]),
            ])
        }
        client.on("sessions.github.options") { _ in
            try await Task.sleep(for: .milliseconds(40))
            return .object(["repository": .string("example/demo")])
        }
        client.on("sessions.branches.list") { _ in
            try await Task.sleep(for: .milliseconds(60))
            return .object(["branches": .array([])])
        }
        client.on("chat.history") { _ in
            try await Task.sleep(for: .milliseconds(60))
            return .object(["messages": .array([])])
        }

        // 1. Adopting server default commit SHA MUST NOT mutate `readKey`, cancel `loadGitHubOptions`, or double-fetch `sessions.diff`
        let model = OpenClawSessionWorkspaceModel(client: client, account: client.account, sessionKey: "agent:otto:main", sessionTitle: "Main")
        model.tab = .diff
        model.diffScope = "commit"
        model.selectedCommitSha = ""
        let keyBefore = model.readKey
        client.resetMetrics()
        let wsWindow = try #require(HostedTestWindow(OpenClawSessionWorkspaceView(model: model)))
        defer { wsWindow.tearDown() }
        try? await Task.sleep(for: .milliseconds(350))
        let diffCalls = client.callCount("sessions.diff")
        let ghCalls = client.callCount("sessions.github.options")
        let keyAfter = model.readKey
        print("PERF_PROOF [I-32] workspaceCommitSwitch diffCalls=\(diffCalls) ghCalls=\(ghCalls) readKeyStable=\(keyBefore == keyAfter)")
        #expect(model.selectedCommitSha == "abc1111")
        #expect(diffCalls == 1, "I-32: .task(id: readKey) self-cancelled and fired sessions.diff \(diffCalls)x instead of 1")
        #expect(ghCalls == 1, "I-32: loadGitHubOptions was aborted or duplicated (count=\(ghCalls))")
        #expect(keyBefore == keyAfter, "I-32: adopting default commit SHA mutated readKey")

        // 2. Branches tab runs `sessions.branches.list` and `chat.history` in parallel
        model.tab = .branches
        client.resetMetrics()
        let brStart = ContinuousClock.now
        await model.loadCurrentTab()
        let brMs = elapsedMs(since: brStart)
        let brConc = client.maxConcurrent
        print("PERF_PROOF [I-32] workspaceBranchesMs=\(Int(brMs)) maxConc=\(brConc)")
        #expect(brConc >= 2 && brMs < 115, "I-32: loadBranchesAndUserTurns ran sequentially (\(Int(brMs))ms, maxConc=\(brConc))")
    }

    // MARK: I-33 (IP-13 + IP-16 / OC-7, OC-11, P1) — Scoped Event Routing, Schema Cache, Lifecycle & Bulk Import

    @Test func i33_attentionCenterScopedRouting() async throws {
        let vault = AccountVault(service: "hq.tests.lane-f.attn.\(UUID().uuidString)", signedOutKey: UUID().uuidString)
        defer { vault.removeAll() }
        let client = LaneFPerfClient()
        let store = AccountStore(vault: vault)
        let signIn = SignInService(store: store)
        signIn.debugClientFactory = { _ in client }
        let app = AppModel(signIn: signIn)
        app.activate(client.account)
        defer { app.signOut() }

        let center = OpenClawAttentionCenter()
        center.follow(app)
        defer { center.follow(nil) }
        try? await Task.sleep(for: .milliseconds(350))
        // Initial read populates all domains; now emit ONE question.requested event.
        client.resetMetrics()
        client.emitOpenClawEvent(name: "question.requested", payload: .object(["id": .string("q-1")]))
        try? await Task.sleep(for: .milliseconds(350))

        let methods = client.recordedCalls.map(\.method).sorted()
        print("PERF_PROOF [I-33] attentionMethodsForQuestionEvent=\(methods)")
        #expect(methods == ["question.list"], "I-33: question.requested blasted \(methods.count) RPCs (\(methods)) instead of only question.list")
    }

    @Test func i33_workboardDebounceDreamingFilterConfigSchemaCache() async throws {
        // 1. Workboard debounce for `plugin.workboard.changed` bursts
        let wbClient = LaneFPerfClient()
        wbClient.on("workboard.boards.list") { _ in .object(["boards": .array([.object(["id": .string("b1"), "name": .string("Main")])])]) }
        wbClient.on("workboard.cards.list") { _ in .object(["cards": .array([]), "statuses": .array([.string("ready")])]) }
        let wbModel = OpenClawWorkboardModel(client: wbClient, account: wbClient.account, bots: [])
        let wbWin = try #require(HostedTestWindow(OpenClawWorkboardView(model: wbModel)))
        defer { wbWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(100))
        wbClient.resetMetrics()
        for _ in 0..<10 {
            wbClient.emitOpenClawEvent(name: "plugin.workboard.changed", payload: .object(["boardId": .string("b1")]))
            try? await Task.sleep(for: .milliseconds(12))
        }
        try? await Task.sleep(for: .milliseconds(650))
        let wbCardReads = wbClient.callCount("workboard.cards.list")
        print("PERF_PROOF [I-33] workboard10EventsCardsListCalls=\(wbCardReads) (expected <= 1)")
        #expect(wbCardReads <= 1, "I-33: 10 workboard.changed events triggered \(wbCardReads) unthrottled workboard.cards.list RPCs")

        // 2. Dreaming ignores unrelated `cron` events
        let drClient = LaneFPerfClient()
        drClient.on("agents.list") { _ in .object(["defaultId": .string("otto"), "agents": .array([.object(["id": .string("otto")])])]) }
        drClient.on("doctor.memory.status") { _ in .object(["agentId": .string("otto")]) }
        drClient.on("doctor.memory.dreamDiary") { _ in .object(["found": .bool(false)]) }
        drClient.on("config.get") { _ in .object(["hash": .string("dh1"), "sourceConfig": .object([:])]) }
        let drModel = OpenClawDreamingModel(client: drClient, account: drClient.account, bots: [])
        let drWin = try #require(HostedTestWindow(OpenClawDreamingView(model: drModel)))
        defer { drWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(100))
        drClient.resetMetrics()
        drClient.emitOpenClawEvent(name: "cron", payload: .object(["jobId": .string("weather-daily"), "name": .string("Weather")]))
        try? await Task.sleep(for: .milliseconds(250))
        let unrelatedCronCalls = drClient.recordedCalls.count
        print("PERF_PROOF [I-33] dreamingUnrelatedCronRPCs=\(unrelatedCronCalls) (expected 0)")
        #expect(unrelatedCronCalls == 0, "I-33: unrelated cron event fired \(unrelatedCronCalls) RPCs in OpenClawDreamingView")

        // 3. OpenClawConfigModel caches static `config.schema` across form edits
        let cfgClient = LaneFPerfClient()
        let rev = Locked(1)
        cfgClient.on("config.get") { _ in
            let r = rev.value
            return .object([
                "exists": .bool(true), "valid": .bool(true), "hash": .string("h-\(r)"),
                "sourceConfig": .object(["logging": .object(["level": .string("info")])]),
            ])
        }
        cfgClient.on("config.patch") { _ in
            let next = rev.mutate { v -> Int in v += 1; return v }
            return .object(["ok": .bool(true), "hash": .string("h-\(next)")])
        }
        cfgClient.on("config.schema") { _ in
            .object(["schema": .object(["properties": .object(["logging": .object(["type": .string("object")])])]), "uiHints": .object([:])])
        }
        let cfgModel = OpenClawConfigModel(client: cfgClient, account: cfgClient.account)
        await cfgModel.load()
        _ = await cfgModel.patchPath(["logging", "level"], value: .string("debug"), note: "test 1")
        _ = await cfgModel.patchPath(["logging", "level"], value: .string("warn"), note: "test 2")
        _ = await cfgModel.patchPath(["logging", "level"], value: .string("info"), note: "test 3")
        let schemaCalls = cfgClient.callCount("config.schema")
        print("PERF_PROOF [I-33] configSchemaCallsAfter3Patches=\(schemaCalls) (expected 1)")
        #expect(schemaCalls == 1, "I-33: OpenClawConfigModel re-fetched static config.schema \(schemaCalls)x across 3 patches")
    }

    @Test func i33_memoryWikiCancelsRetryOnDisappearAndSecretsParallelBulkImport() async throws {
        // 1. MemoryWiki cancels `wikiRebuildRetryTask` on view disappear
        let wikiClient = LaneFPerfClient()
        wikiClient.on("wiki.overview") { _ in
            throw RPCError(code: -32602, message: "Rebuilding", data: .object(["state": .string("rebuilding"), "retryAfterMs": .number(500)]))
        }
        let wikiModel = OpenClawMemoryWikiModel(client: wikiClient, account: wikiClient.account, bots: [])
        wikiModel.tab = .wiki
        let wikiWin = try #require(HostedTestWindow(OpenClawMemoryWikiView(model: wikiModel)))
        await wikiModel.loadWikiOverview()
        #expect(wikiClient.callCount("wiki.overview") == 1)
        // Dismiss view while model stays retained (matching MorePageController.retained = [model])
        wikiWin.tearDown()
        try? await Task.sleep(for: .milliseconds(750))
        let postDisappearCalls = wikiClient.callCount("wiki.overview")
        print("PERF_PROOF [I-33] wikiRebuildOverviewCallsAfterDisappear=\(postDisappearCalls) (expected 1)")
        #expect(postDisappearCalls == 1, "I-33: wikiRebuildRetryTask leaked and fired \(postDisappearCalls - 1) retry RPC(s) after onDisappear")

        // 2. OpenClawSecretsModel.runBulkImport uses bounded parallelism (<= 4 workers)
        let secClient = LaneFPerfClient()
        secClient.setDefaultDelayMs(50)
        secClient.on("secrets.store.set") { _ in .object(["ok": .bool(true)]) }
        secClient.on("secrets.store.list") { _ in .object(["entries": .array([])]) }
        let secModel = OpenClawSecretsModel(client: secClient, account: secClient.account)
        secModel.bulkEnvText = (0..<12).map { "DEMO_KEY_\($0)=val_\($0)" }.joined(separator: "\n")
        secClient.resetMetrics()
        let bulkStart = ContinuousClock.now
        await secModel.runBulkImport()
        let bulkMs = elapsedMs(since: bulkStart)
        let bulkConc = secClient.maxConcurrent(for: "secrets.store.set")
        print("PERF_PROOF [I-33] secretsBulk12Ms=\(Int(bulkMs)) maxConc=\(bulkConc) (expected <= 400ms, 2...4)")
        #expect(bulkConc >= 2 && bulkConc <= 4, "I-33: runBulkImport concurrency=\(bulkConc) (expected bounded 2...4)")
        #expect(bulkMs < 400, "I-33: 12-key runBulkImport ran sequentially in \(Int(bulkMs))ms")
    }

    // MARK: I-36 (IP-22 / OC-12, OC-13, P2) — View Caches, UserDefaults Write-Back, Known Pruning & Formatters

    @Test func i36_workboardLoadViewChoicesNoWriteBackAndQuestionsKnownPruned() async throws {
        // 1. Workboard `onAppear` -> `loadViewChoices()` MUST NOT echo writes back to UserDefaults
        let boardId = "perf-board-\(UUID().uuidString)"
        let store = UserDefaults.standard
        let keys = ["layout", "density", "emptyColumns", "donePeriod"].map { "openclaw.workboard.\($0).\(boardId)" }
        defer { keys.forEach { store.removeObject(forKey: $0) } }
        store.set(OpenClawWorkboardModel.BoardLayout.list.rawValue, forKey: keys[0])
        store.set(OpenClawWorkboardModel.Density.compact.rawValue, forKey: keys[1])
        store.set(OpenClawWorkboardModel.EmptyColumns.hide.rawValue, forKey: keys[2])
        store.set(OpenClawWorkboardModel.DonePeriod.week.rawValue, forKey: keys[3])

        let wbClient = LaneFPerfClient()
        let wbModel = OpenClawWorkboardModel(client: wbClient, account: wbClient.account, bots: [])
        wbModel.selectedBoardId = boardId

        let udWrites = Locked(0)
        let token = NotificationCenter.default.addObserver(forName: UserDefaults.didChangeNotification, object: store, queue: nil) { _ in
            udWrites.mutate { $0 += 1 }
        }
        defer { NotificationCenter.default.removeObserver(token) }

        let wbWin = try #require(HostedTestWindow(OpenClawWorkboardView(model: wbModel)))
        defer { wbWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(150))
        let writesDuringLoad = udWrites.value
        print("PERF_PROOF [I-36] workboardUserDefaultsWritesOnAppear=\(writesDuringLoad) (expected 0)")
        #expect(wbModel.layout == .list && wbModel.density == .compact)
        #expect(writesDuringLoad == 0, "I-36: loadViewChoices() triggered \(writesDuringLoad) synchronous UserDefaults write-back(s)")

        // 2. OpenClawQuestionsModel.known MUST prune resolved questions beyond cap (<= 64 resolved)
        let qClient = LaneFPerfClient()
        let qModel = OpenClawQuestionsModel(client: qClient, account: qClient.account)
        qModel.foldedByUser = true
        for i in 0..<120 {
            let qid = "q-\(i)"
            qClient.on("question.list") { _ in
                .object(["questions": .array([
                    .object([
                        "id": .string(qid),
                        "title": .string("Question \(i)"),
                        "questions": .array([.object(["questionId": .string("s1"), "question": .string("Yes?")])]),
                    ]),
                ])])
            }
            await qModel.load()
        }
        // Final active list contains only q-119; q-0..q-118 are resolved (119 resolved > 64 cap).
        qModel.noteResolved(.object(["id": .string("q-0"), "status": .string("answered")]))
        let keptAncient = qModel.recent.contains { $0.id == "q-0" }
        qModel.noteResolved(.object(["id": .string("q-118"), "status": .string("answered")]))
        let keptRecent = qModel.recent.contains { $0.id == "q-118" }
        print("PERF_PROOF [I-36] questionsKnownPrunedAncient=\(!keptAncient) keptRecent=\(keptRecent)")
        #expect(!keptAncient, "I-36: OpenClawQuestionsModel.known grew unboundedly and retained q-0 after 119 resolved questions")
        #expect(keptRecent, "I-36: OpenClawQuestionsModel.known must still retain recently resolved questions")

        // 3. ConfigForm caches `config.schema.lookup` per dotPath
        let cfgClient = LaneFPerfClient()
        cfgClient.on("config.get") { _ in
            .object(["exists": .bool(true), "valid": .bool(true), "hash": .string("ch1"), "sourceConfig": .object(["tools": .object([:]), "logging": .object([:])])])
        }
        cfgClient.on("config.schema") { _ in
            .object([
                "schema": .object(["properties": .object([
                    "tools": .object(["type": .string("object"), "properties": .object(["enabled": .object(["type": .string("boolean")])])]),
                    "logging": .object(["type": .string("object"), "properties": .object(["level": .object(["type": .string("string")])])]),
                ])]),
                "uiHints": .object([:]),
            ])
        }
        cfgClient.on("config.schema.lookup") { _ in .object(["reloadKind": .string("hot")]) }
        let cfgModel = OpenClawConfigModel(client: cfgClient, account: cfgClient.account)
        await cfgModel.load()
        cfgClient.resetMetrics()
        let nodeWin = try #require(HostedTestWindow(OpenClawConfigNodeEditor(model: cfgModel, path: ["tools"], showsErrors: false)))
        defer { nodeWin.tearDown() }
        try? await Task.sleep(for: .milliseconds(100))
        nodeWin.host.rootView = OpenClawConfigNodeEditor(model: cfgModel, path: ["logging"], showsErrors: false)
        try? await Task.sleep(for: .milliseconds(100))
        nodeWin.host.rootView = OpenClawConfigNodeEditor(model: cfgModel, path: ["tools"], showsErrors: false)
        try? await Task.sleep(for: .milliseconds(100))
        let toolsLookups = cfgClient.recordedCalls.filter { $0.method == "config.schema.lookup" && $0.params["path"]?.string == "tools" }.count
        print("PERF_PROOF [I-36] configSchemaLookupCallsForTools=\(toolsLookups) (expected 1)")
        #expect(toolsLookups == 1, "I-36: OpenClawConfigNodeEditor re-fetched config.schema.lookup for 'tools' \(toolsLookups)x")
    }

    @Test func i36_derivedCachesAndSharedFormattersThroughput() async {
        // 1. Workboard O(S x C) status counts vs cached single-pass counts
        let client = LaneFPerfClient()
        let wb = OpenClawWorkboardModel(client: client, account: client.account, bots: [])
        wb.statuses = ["backlog", "ready", "in_progress", "blocked", "review", "qa", "done", "archived"]
        wb.cards = (0..<500).map { i in
            OpenClawWorkboardModel.Card(
                id: "c-\(i)", boardId: "b1", title: "Card \(i) alpha", notes: "Detailed notes for card \(i)",
                status: wb.statuses[i % wb.statuses.count], priority: "normal",
                assignee: "otto", sessionKey: nil, runId: nil, executionStatus: nil,
                updatedAt: nil, createdAt: nil, archived: false, archivedAt: nil,
                labels: ["ios", "perf"], comments: [], commentCount: 0,
                attemptCount: 0, failureCount: 0, links: [], proofs: [],
                diagnostics: [], hasClaim: false, claimOwner: nil, templateId: nil, workspace: nil
            )
        }
        wb.searchText = "alpha"
        let wbStart = ContinuousClock.now
        var wbSum = 0
        for _ in 0..<20 {
            for st in ["all"] + wb.statuses {
                wbSum += wb.countForStatus(st)
            }
        }
        let wbMs = elapsedMs(since: wbStart)

        // 2. Models O(P x M) provider modelCount vs pre-indexed dictionary
        let models = OpenClawModelsModel(client: client, account: client.account)
        models.catalogModels = (0..<600).map { i in "prov-\(i % 20)/model-\(i)" }
        let modStart = ContinuousClock.now
        var modSum = 0
        for _ in 0..<100 {
            for p in 0..<20 { modSum += models.modelCount(for: "prov-\(p)") }
        }
        let modMs = elapsedMs(since: modStart)

        // 3. Activity O(N) sessionWords scan vs O(1) sessionByKey dictionary
        let act = OpenClawActivityModel(client: client, account: client.account)
        act.feedSessions = (0..<300).map { i in
            OpenClawActivityModel.SessionFeedRow(
                key: "agent:otto:s-\(i)", title: "Session \(i)", agentId: "otto", status: "idle",
                summaryHeadline: nil, summaryText: nil, updatedAtMs: 1_750_000_000_000,
                branch: nil, channel: nil, isAutomation: false, hasActiveRun: false, runId: nil,
                recapState: nil, recapUpdatedAtMs: nil, canEnsureRecap: false, preview: nil, hasImages: nil
            )
        }
        let actStart = ContinuousClock.now
        var actLen = 0
        for _ in 0..<40 {
            for i in 0..<120 { actLen += act.sessionWords(for: "agent:otto:s-\(299 - i)").count }
        }
        let actMs = elapsedMs(since: actStart)

        // 4. Shared formatters across GatewayPieces, AgentFiles, WikiSubViews (2,000 calls)
        let fmtStart = ContinuousClock.now
        var fmtLen = 0
        let sampleMs = (Date().timeIntervalSince1970 - 300) * 1000
        for i in 0..<1_000 {
            fmtLen += OpenClawGatewayText.bytes(Double(1_048_576 * (i % 10 + 1))).count
            fmtLen += (OpenClawAgentFilesModel.formatRelativeMs(sampleMs) ?? "").count
            fmtLen += OCMemoryText.ago("2026-12-30T10:00:00.000Z").count
        }
        let fmtMs = elapsedMs(since: fmtStart)

        print("PERF_PROOF [I-36] workboardCountsMs=\(Int(wbMs)) modelsCountMs=\(Int(modMs)) activityLookupMs=\(Int(actMs)) formatters3kMs=\(Int(fmtMs)) sums=\(wbSum)/\(modSum)/\(actLen)/\(fmtLen)")
        #expect(wbSum == 20 * 1_000)
        #expect(modSum == 100 * 600)
        #expect(actLen > 0 && fmtLen > 0)
        #expect(wbMs < 30, "I-36: Workboard countForStatus took \(Int(wbMs))ms across 20 renders (expected < 30ms cached)")
        #expect(modMs < 15, "I-36: Models modelCount took \(Int(modMs))ms (expected < 15ms indexed)")
        #expect(actMs < 25, "I-36: Activity sessionWords took \(Int(actMs))ms (expected < 25ms indexed)")
        #expect(fmtMs < 80, "I-36: 3,000 formatter calls took \(Int(fmtMs))ms (expected < 80ms with shared OpenClawFormatters)")
    }
}
