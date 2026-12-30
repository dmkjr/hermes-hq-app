import Foundation
import Synchronization
import Testing
import UIKit
import WebKit
@testable import HermesHQNative

/// Phase 2 proof-first performance regression suite for HQ 2 iOS Chat Lane B (`I-2`, `I-3`, `I-23`, `I-24`, `I-25`,
/// chat parts of `I-26`, and chat parts of `I-35`: `CH-1` through `CH-10`).
/// Every test compiles against unmodified `main`, fails on `main` with concrete before-metrics, and passes after fixes.
@MainActor @Suite(.serialized) struct ChatPerfProofTests {
    private let style = ChatStyle.make(category: .large)
    private let epoch = Date(timeIntervalSince1970: 1_800_000_000)

    private func bubble(_ text: String, id: String, scope: String, streaming: Bool) -> ChatRow {
        var m = ChatMessage(id: id, role: .assistant, parts: [.text(text)], timestamp: epoch, rowId: nil)
        m.isStreaming = streaming
        let rows = ChatRowBuilder.build(.init(messages: [m], isRunning: streaming, botName: "Aurora", expanded: [], now: epoch, scope: scope))
        return rows.first { $0.isBubble }!
    }

    private func windowHost() throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let root = UIViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        return window
    }

    // MARK: - CH-1 (I-2, P0): Streaming O(N²) Markdown & Table Re-Parse/Re-Layout

    @Test func ch1StreamingMarkdownExtendFenceListPrefixAndTableScaling() throws {
        // 1. Multi-block prose + open code fence: `TextLayout.extendFence` fails on main when blocks.count > 1.
        let proseAndFence = "Here is the implementation:\n\n```swift\nlet alpha = 1\n"
        let prev = MarkdownRenderer.render(proseAndFence, style: style, streaming: true)
        #expect(prev.blocks.count == 2)
        let extended = TextLayout.extendFence(proseAndFence + "let beta = 2\n", previous: prev)
        let extendHit = extended != nil
        if let extended {
            let full = MarkdownRenderer.render(proseAndFence + "let beta = 2\n", style: style, streaming: true)
            #expect(extended.blocks.count == full.blocks.count)
            #expect(extended.plainText == full.plainText)
        }

        // 2. Prose + 20-item bullet list: `StreamPass` fails to reuse settled prefix on main.
        var listPrefix = "Summary of findings:\n\n"
        for i in 1...20 { listPrefix += "- Finding item \(i) with **emphasis** and `symbol_\(i)`\n" }
        listPrefix += "\n"
        let seedPass = MarkdownRenderer.StreamPass()
        _ = MarkdownRenderer.render(listPrefix + "First tail word", style: style, streaming: true, streamPass: seedPass)
        let nextPass = MarkdownRenderer.StreamPass(previous: seedPass.next)
        let listIncremental = MarkdownRenderer.render(listPrefix + "First tail word continued", style: style, streaming: true, streamPass: nextPass)
        let listFull = MarkdownRenderer.render(listPrefix + "First tail word continued", style: style, streaming: true)
        #expect(listIncremental.blocks.count == listFull.blocks.count)
        let listPrefixReused = nextPass.reused

        // 2b. Streaming reply with a bare image path must not bypass MarkdownPreprocess bare-path extraction.
        let barePathPass = MarkdownRenderer.StreamPass(previous: seedPass.next)
        let barePathMarkdown = listPrefix + "Saved chart at /tmp/report/chart.png\n"
        let bareStreaming = MarkdownRenderer.render(barePathMarkdown, style: style, streaming: true, streamPass: barePathPass)
        let bareFull = MarkdownRenderer.render(barePathMarkdown, style: style, streaming: true)
        #expect(bareStreaming.blocks.count == bareFull.blocks.count,
                "CH-1: streaming incremental render must preserve bare-path media extraction")
        #expect(bareStreaming.blocks.contains { if case .media = $0 { return true }; return false },
                "CH-1: bare .png path in streaming tail must still extract a media block")

        // 3. Streaming 30x5 markdown table: measure scaling of last 15 rows vs first 15 rows through TextLayout.
        let scope = "ch1-table|\(UUID().uuidString)"
        let clock = ContinuousClock()
        var tableText = "Benchmark summary:\n\n| Service | Latency | Throughput | Region | Notes |\n| --- | --- | --- | --- | --- |\n"
        var firstHalfMs: Double = 0
        var secondHalfMs: Double = 0
        for rowIdx in 1...30 {
            let note = rowIdx == 20 ? "steady\tbatch payload \(rowIdx)" : "steady batch payload \(rowIdx)"
            tableText += "| node-\(rowIdx) | \(rowIdx * 3)ms | \(1000 + rowIdx * 25) rps | us-west-\(rowIdx % 4) | \(note) |\n"
            let row = bubble(tableText, id: "tbl-1", scope: scope, streaming: true)
            let dur = clock.measure {
                _ = TextLayout.layout(row, width: 390, style: style, keep: true)
            }
            let ms = Double(dur.components.seconds) * 1000 + Double(dur.components.attoseconds) / 1e15
            if rowIdx <= 15 { firstHalfMs += ms } else { secondHalfMs += ms }
        }
        // Verify incremental table rendering matches full MarkdownRenderer.render TSV sanitization (`TableText.text`).
        let finalTableRow = bubble(tableText, id: "tbl-1", scope: scope, streaming: true)
        if case .bubble(let b) = finalTableRow.kind,
           case .table(let incrementalTable)? = TextLayout.rendered(b, row: finalTableRow, style: style).blocks.last,
           case .table(let fullTable)? = MarkdownRenderer.render(tableText, style: style, streaming: true).blocks.last {
            #expect(incrementalTable.plain == fullTable.plain,
                    "CH-1: extendTable must sanitize cell tabs/newlines via TableText.text identically to full render")
        }
        let ratio = secondHalfMs / max(0.001, firstHalfMs)
        print(String(format: "[PROOF CH-1] extendFenceMultiBlock=%@ listPrefixReused=%@ tableFirst15=%.1fms tableSecond15=%.1fms ratio=%.2fx",
                     extendHit ? "HIT" : "MISS", listPrefixReused ? "YES" : "NO", firstHalfMs, secondHalfMs, ratio))

        #expect(extendHit, "CH-1: TextLayout.extendFence must extend trailing code block when previous.blocks.count >= 1")
        #expect(listPrefixReused, "CH-1: StreamPass must reuse settled prose+list prefix across \\n\\n boundary")
        #expect(ratio < 2.2, "CH-1: streaming table layout should scale near-linearly (second15/first15 = \(String(format: "%.2f", ratio))x, expected < 2.2x)")
    }

    // MARK: - CH-2 (I-3, P0): Unbounded N-Thread Full-History Downloads & @MainActor Hydration.fold (SE-0461 Trap)

    private nonisolated final class ThreadPerfGateway: GatewayClient, Sendable {
        let account: GatewayAccount
        private struct State: Sendable {
            var inFlight = 0
            var peakInFlight = 0
            var requests = 0
            var rowsReturned = 0
            var pageHits: [String: Int] = [:]
            var events: [UUID: AsyncStream<GatewayEvent>.Continuation] = [:]
            var states: [UUID: AsyncStream<ConnectionState>.Continuation] = [:]
        }
        private let state = Mutex(State())
        let threadCount: Int
        let rowsPerThread: Int
        let delayMs: Int

        init(threadCount: Int, rowsPerThread: Int, delayMs: Int = 60) {
            self.threadCount = threadCount
            self.rowsPerThread = rowsPerThread
            self.delayMs = delayMs
            self.account = GatewayAccount(id: "http://127.0.0.1:9717|ch2-\(UUID().uuidString)",
                                          baseURL: URL(string: "http://127.0.0.1:9717")!,
                                          kind: .password, username: "tester", label: "fixture")
        }

        var metrics: (peak: Int, requests: Int, rows: Int) {
            state.withLock { ($0.peakInFlight, $0.requests, $0.rowsReturned) }
        }

        func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
            if path.contains("/messages") {
                state.withLock { st in
                    st.inFlight += 1
                    st.peakInFlight = max(st.peakInFlight, st.inFlight)
                    st.requests += 1
                }
                defer { state.withLock { $0.inFlight -= 1 } }
                if delayMs > 0 { try await Task.sleep(for: .milliseconds(delayMs)) }

                let limit = Int(query.first { $0.name == "limit" }?.value ?? "500") ?? 500
                let offset = Int(query.first { $0.name == "offset" }?.value ?? "0") ?? 0
                let order = query.first { $0.name == "order" }?.value ?? "latest"
                guard order == "oldest" || order == "latest" else {
                    throw HTTPError(status: 400, body: nil)
                }

                let start: Int
                let end: Int
                let hasMore: Bool
                if order == "oldest" {
                    start = min(offset, rowsPerThread)
                    end = min(rowsPerThread, start + limit)
                    hasMore = end < rowsPerThread
                } else {
                    let newestEnd = max(0, rowsPerThread - offset)
                    start = max(0, newestEnd - limit)
                    end = newestEnd
                    hasMore = start > 0
                }
                var rows: [JSONValue] = []
                rows.reserveCapacity(max(0, end - start))
                for idx in start..<end {
                    let role = idx % 2 == 0 ? "user" : "assistant"
                    rows.append([
                        "id": .number(Double(idx + 1)),
                        "role": .string(role),
                        "content": .string("Thread message \(idx) with sample content for hydration folding."),
                        "timestamp": .number(1_800_000_000 + Double(idx)),
                    ])
                }
                state.withLock { $0.rowsReturned += rows.count }
                let payload: JSONValue = [
                    "messages": .array(rows),
                    "pagination": [
                        "limit": .number(Double(limit)),
                        "offset": .number(Double(offset)),
                        "order": .string(order),
                        "returned": .number(Double(rows.count)),
                        "has_more": .bool(hasMore),
                    ],
                ]
                return encodeJSON(payload)
            }
            if path == "/api/profiles/sessions/sidebar" {
                throw HTTPError(status: 404, body: nil)
            }
            if path == "/api/profiles/sessions" || path == "/api/sessions" {
                let source = query.first { $0.name == "source" }?.value
                if source == "cron" { return encodeJSON(["sessions": []]) }
                var list: [JSONValue] = []
                for i in 0..<threadCount {
                    list.append([
                        "id": .string("thread-\(i)"),
                        "profile": "default",
                        "title": .string("Side Thread \(i)"),
                        "parent_session_id": "parent-bot-chat",
                        "started_at": .number(1_800_000_000 + Double(i * 10)),
                        "last_active": .number(1_800_000_100 + Double(i * 10)),
                        "message_count": .number(Double(rowsPerThread)),
                    ])
                }
                return encodeJSON(["sessions": .array(list)])
            }
            return Data("{}".utf8)
        }

        func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
            if method == "sessions.list" {
                var list: [JSONValue] = []
                for i in 0..<threadCount {
                    list.append([
                        "id": .string("thread-\(i)"),
                        "profile": "default",
                        "title": .string("Side Thread \(i)"),
                        "parent_session_id": "parent-bot-chat",
                        "started_at": .number(1_800_000_000 + Double(i * 10)),
                        "last_active": .number(1_800_000_100 + Double(i * 10)),
                        "message_count": .number(Double(rowsPerThread)),
                    ])
                }
                return ["sessions": .array(list)]
            }
            return [:]
        }

        func events() -> AsyncStream<GatewayEvent> {
            let id = UUID()
            return AsyncStream { cont in
                state.withLock { $0.events[id] = cont }
                cont.onTermination = { [weak self] _ in self?.state.withLock { _ = $0.events.removeValue(forKey: id) } }
            }
        }

        func connectionStates() -> AsyncStream<ConnectionState> {
            let id = UUID()
            return AsyncStream { cont in
                state.withLock { $0.states[id] = cont }
                cont.yield(.ready)
                cont.onTermination = { [weak self] _ in self?.state.withLock { _ = $0.states.removeValue(forKey: id) } }
            }
        }

        var latestReady: JSONValue? { ["heartbeat": true, "change_events": true, "replay_epoch": "fixture-epoch"] }
        func replayedCursor(session: String) async -> Int? { nil }
        func appDidBecomeActive() {}
        func appDidEnterBackground() {}
        func shutdown() {}
    }

    @Test func ch2ThreadStoreConcurrencyBoundFetchAllCapAndOffMainFold() async throws {
        // Part A: ThreadStore with 15 listed threads (1,200 rows each) -> prove uncapped concurrency (15) & full-history download (18,000 rows) on main.
        let gw = ThreadPerfGateway(threadCount: 15, rowsPerThread: 1_200, delayMs: 60)
        let tag = UUID().uuidString
        let vault = AccountVault(service: "hqn.tests.ch2.\(tag)", signedOutKey: "hqn.tests.ch2.so.\(tag)")
        let service = SignInService(store: AccountStore(vault: vault))
        service.debugClientFactory = { _ in gw }
        let app = AppModel(signIn: service)
        app.activate(gw.account)
        defer {
            app.threadStore.reset()
            app.endSession(SignInService.Prefill(address: gw.account.baseURL.absoluteString, username: gw.account.username))
            app.botStore?.removeCachedData()
            app.sessionStore?.removeCachedData()
            vault.removeAll()
        }

        // Wait for SessionStore to populate the 15 thread rows, or record BotThreadLinks directly once loaded.
        let store = try #require(app.sessionStore)
        #expect(await waitUntil(timeout: .seconds(5)) { store.rowsById.count >= 15 })
        for i in 0..<15 {
            store.recordBotThread(BotThreadLink(storedId: "thread-\(i)", profile: "default", parentId: "parent-bot-chat",
                                                startedAt: 1_800_000_000 + Double(i * 10), anchorRow: i + 1))
        }

        _ = app.threadStore.threads(profile: "default", parentIds: ["parent-bot-chat"], isBotChat: true)
        #expect(await waitUntil(timeout: .seconds(10)) {
            let list = app.threadStore.threads(profile: "default", parentIds: ["parent-bot-chat"], isBotChat: true)
            return list.count == 15 && list.allSatisfy { !$0.messages.isEmpty }
        })
        let threadMetrics = gw.metrics

        // Part A2: 41-row truncated legacy thread (closing-note seed + wrapped first user row in tail, knownAnchorRow != nil)
        // loaded through ThreadStore must strip seed boilerplate and cleanly project the wrapped user prompt via `order=latest`.
        let legacySeedRows = [ThreadSeed.Row(role: .user, text: "seed prompt"),
                              ThreadSeed.Row(role: .assistant, text: "seed reply\n\n" + ThreadSeed.closingNote(running: false, anchorRow: 7))]
        let legacyWrapped = ThreadSeed.apiText("Real 41-row question", rows: legacySeedRows)
        var legacyRows: [JSONValue] = [
            ["id": 1, "role": "user", "content": "leaked seed user", "timestamp": 1_800_000_001],
            ["id": 2, "role": "assistant", "content": .string("leaked seed reply\n\n" + ThreadSeed.closingNote(running: false, anchorRow: 7)), "timestamp": 1_800_000_002],
            ["id": 3, "role": "user", "content": .string(legacyWrapped), "timestamp": 1_800_000_003],
        ]
        for i in 4...41 {
            legacyRows.append(["id": .number(Double(i)), "role": i % 2 == 0 ? "assistant" : "user",
                               "content": .string("Follow-up turn \(i)"), "timestamp": .number(1_800_000_000 + Double(i))])
        }
        let frozenLegacyRows = legacyRows
        let legacyAccount = GatewayAccount(id: "http://127.0.0.1:9717|ch2leg-\(UUID().uuidString)",
                                           baseURL: URL(string: "http://127.0.0.1:9717")!,
                                           kind: .password, username: "tester", label: "fixture")
        let legacyClient = FakeGatewayClient(account: legacyAccount)
        let legacySessionRow: JSONValue = [
            "id": "legacy-41", "profile": "default", "title": "Legacy 41",
            "parent_session_id": "parent-legacy-41",
            "started_at": 1_800_000_001, "last_active": 1_800_000_041, "message_count": 41,
        ]
        legacyClient.onCall { method, _ in
            if method == "sessions.list" { return ["sessions": [legacySessionRow]] }
            return [:]
        }
        legacyClient.onRest { path, query in
            if path.contains("/messages") {
                let order = query.first { $0.name == "order" }?.value ?? "latest"
                guard order == "oldest" || order == "latest" else { throw HTTPError(status: 400, body: nil) }
                let limit = Int(query.first { $0.name == "limit" }?.value ?? "40") ?? 40
                let slice = order == "oldest" ? Array(frozenLegacyRows.prefix(limit)) : Array(frozenLegacyRows.suffix(limit))
                return encodeJSON(["session_id": "legacy-41", "profile": "default", "messages": .array(slice),
                                   "pagination": ["limit": .number(Double(limit)), "offset": 0, "order": .string(order),
                                                  "returned": .number(Double(slice.count)), "has_more": .bool(slice.count < frozenLegacyRows.count)]])
            }
            if path == "/api/profiles/sessions/sidebar" { throw HTTPError(status: 404, body: nil) }
            if path == "/api/profiles/sessions" || path == "/api/sessions" {
                let source = query.first { $0.name == "source" }?.value
                if source == "cron" { return encodeJSON(["sessions": []]) }
                return encodeJSON(["sessions": [legacySessionRow]])
            }
            return Data("{}".utf8)
        }
        let legacyTag = UUID().uuidString
        let legacyVault = AccountVault(service: "hqn.tests.ch2leg.\(legacyTag)", signedOutKey: "hqn.tests.ch2leg.so.\(legacyTag)")
        let legacyService = SignInService(store: AccountStore(vault: legacyVault))
        legacyService.debugClientFactory = { _ in legacyClient }
        let legacyApp = AppModel(signIn: legacyService)
        legacyApp.activate(legacyClient.account)
        defer {
            legacyApp.threadStore.reset()
            legacyApp.endSession(SignInService.Prefill(address: legacyClient.account.baseURL.absoluteString, username: legacyClient.account.username))
            legacyApp.botStore?.removeCachedData()
            legacyApp.sessionStore?.removeCachedData()
            legacyVault.removeAll()
        }
        let legacyStore = try #require(legacyApp.sessionStore)
        #expect(await waitUntil(timeout: .seconds(5)) { legacyStore.rowsById["legacy-41"] != nil })
        legacyStore.recordBotThread(BotThreadLink(storedId: "legacy-41", profile: "default", parentId: "parent-legacy-41",
                                                  startedAt: 1_800_000_001, anchorRow: 7))
        _ = legacyApp.threadStore.threads(profile: "default", parentIds: ["parent-legacy-41"], isBotChat: true)
        #expect(await waitUntil(timeout: .seconds(5)) {
            let list = legacyApp.threadStore.threads(profile: "default", parentIds: ["parent-legacy-41"], isBotChat: true)
            return list.first?.messages.isEmpty == false
        })
        let legacyMessages = legacyApp.threadStore.threads(profile: "default", parentIds: ["parent-legacy-41"], isBotChat: true).first?.messages ?? []
        #expect(legacyMessages.first?.plainText == "Real 41-row question",
                "CH-2: ThreadStore preview must strip legacy closing-note seed and project wrapped first user row")
        #expect(!legacyMessages.contains { $0.role == .user && ThreadEnvelope.isUnsafePreview($0.plainText) },
                "CH-2: ThreadStore preview must never leak raw ThreadEnvelope boilerplate")

        // Part B: ThreadFetch.load SE-0461 trap — measure main-thread blocking while folding 2,500 rows.
        let heavyGW = ThreadPerfGateway(threadCount: 1, rowsPerThread: 2_500, delayMs: 0)
        let maxMainStallMs = Mutex<Double>(0)
        let stopProbe = Mutex<Bool>(false)
        let probeTask = Task.detached(priority: .high) {
            while !stopProbe.withLock({ $0 }) {
                let sent = ContinuousClock.now
                let gapMs: Double = await withCheckedContinuation { cont in
                    DispatchQueue.main.async {
                        let gap = sent.duration(to: .now)
                        let ms = Double(gap.components.seconds) * 1000 + Double(gap.components.attoseconds) / 1e15
                        cont.resume(returning: ms)
                    }
                }
                maxMainStallMs.withLock { $0 = max($0, gapMs) }
                try? await Task.sleep(for: .milliseconds(2))
            }
        }
        let loaded = try await ThreadFetch.load(client: heavyGW, storedId: "heavy-thread", profile: "default")
        stopProbe.withLock { $0 = true }
        await probeTask.value
        let loadMainStallMs = maxMainStallMs.withLock { $0 }
        #expect(!loaded.messages.isEmpty)

        // Part C: ChatTranscript.fetchAllRows page cap (60 full pages of 500 small rows, then empty).
        let pagedClient = FakeGatewayClient()
        let pageCounter = Mutex<Int>(0)
        pagedClient.onRest { _, query in
            let offset = Int(query.first { $0.name == "offset" }?.value ?? "0") ?? 0
            let pageIdx = pageCounter.withLock { c -> Int in c += 1; return c }
            if pageIdx > 60 {
                return encodeJSON(["messages": [], "pagination": ["limit": 500, "offset": .number(Double(offset)), "order": "oldest", "returned": 0, "has_more": false]])
            }
            let rows: [JSONValue] = (0..<500).map { i in
                ["id": .number(Double(offset + i + 1)), "role": "user", "content": "x"]
            }
            let more = pageIdx < 60
            return encodeJSON(["messages": .array(rows),
                               "pagination": ["limit": 500, "offset": .number(Double(offset)), "order": "oldest",
                                              "returned": 500, "has_more": .bool(more)]])
        }
        _ = try await ChatTranscript.fetchAllRows(client: pagedClient, storedSessionId: "giant-chat", profile: nil)
        let fetchAllPages = pageCounter.withLock { $0 }

        // Part D: LiveChatSession thread open — projectThreadPage must not synchronously re-fold on @MainActor.
        let h = try ChatHarness(stored: "thread-open-1")
        let seedRows = [ThreadSeed.Row(role: .user, text: "seed q"),
                        ThreadSeed.Row(role: .assistant, text: "seed a\n\n" + ThreadSeed.closingNote(running: false, anchorRow: 5))]
        let wrappedFirst = ThreadSeed.apiText("Actual question", rows: seedRows)
        var threadRows: [JSONValue] = [["id": 10, "role": "user", "content": .string(wrappedFirst), "timestamp": 1_800_000_010]]
        for i in 11...1_510 {
            threadRows.append(["id": .number(Double(i)), "role": i % 2 == 0 ? "user" : "assistant",
                               "content": .string("Thread reply row \(i) with markdown **bold** and `inline` content."),
                               "timestamp": .number(1_800_000_000 + Double(i))])
        }
        let snapshotRows = threadRows
        h.client.onRest { _, query in
            let order = query.first { $0.name == "order" }?.value ?? "latest"
            let rowsToReturn = order == "oldest" ? Array(snapshotRows.prefix(32)) : snapshotRows
            return encodeJSON(["session_id": "thread-open-1", "profile": "default", "messages": .array(rowsToReturn),
                               "pagination": ["limit": .number(Double(rowsToReturn.count)), "offset": 0, "order": .string(order),
                                              "returned": .number(Double(rowsToReturn.count)), "has_more": false]])
        }
        let session = h.make()
        session.menus.isThread = true
        let openMaxStallMs = Mutex<Double>(0)
        let stopOpenProbe = Mutex<Bool>(false)
        let openProbe = Task.detached(priority: .high) {
            while !stopOpenProbe.withLock({ $0 }) {
                let sent = ContinuousClock.now
                let gapMs: Double = await withCheckedContinuation { cont in
                    DispatchQueue.main.async {
                        let gap = sent.duration(to: .now)
                        let ms = Double(gap.components.seconds) * 1000 + Double(gap.components.attoseconds) / 1e15
                        cont.resume(returning: ms)
                    }
                }
                openMaxStallMs.withLock { $0 = max($0, gapMs) }
                try? await Task.sleep(for: .milliseconds(2))
            }
        }
        _ = await h.open()
        stopOpenProbe.withLock { $0 = true }
        await openProbe.value
        let threadOpenMainStallMs = openMaxStallMs.withLock { $0 }
        let firstRow = session.threadFirstUserRow ?? -1
        let projectedFirstText = session.messages.first?.plainText ?? ""
        session.stopObserving()
        session.stopListening()

        print(String(format: "[PROOF CH-2] peakConcurrency=%d threadRequests=%d threadRows=%d loadMainStall=%.1fms fetchAllPages=%d firstRow=%d openMainStall=%.1fms firstText=%@",
                     threadMetrics.peak, threadMetrics.requests, threadMetrics.rows, loadMainStallMs, fetchAllPages, firstRow, threadOpenMainStallMs, projectedFirstText))

        #expect(projectedFirstText == "Actual question")
        #expect(threadMetrics.peak <= 3, "CH-2: ThreadStore concurrent reads must be capped <= 3 (was \(threadMetrics.peak))")
        #expect(threadMetrics.rows <= 15 * 60, "CH-2: ThreadStore folded previews must fetch bounded tail instead of full 1,200-row history (fetched \(threadMetrics.rows) rows)")
        #expect(loadMainStallMs < 25, "CH-2: ThreadFetch.load must be @concurrent so Hydration.fold does not stall MainActor (stalled \(String(format: "%.1f", loadMainStallMs))ms)")
        #expect(fetchAllPages <= 40, "CH-2: ChatTranscript.fetchAllRows must cap pages <= 40 (fetched \(fetchAllPages) pages)")
    }

    // MARK: - CH-3 (I-23, P1): Duplicate input() Calls & Full-History Scans / HelperStatusRows.Plan

    private final class ActivitySpySession: ChatSessionModel, ChatActivityProviding, ChatToolDetails, ChatBackgroundResultSource {
        let title = "Aurora"
        let profile = "aurora"
        let head: JSONValue? = nil
        var messagesStorage: [ChatMessage] = []
        var messagesReadCount = 0
        var toolDetailCallCount = 0
        var backgroundResultCallCount = 0
        var messages: [ChatMessage] {
            messagesReadCount += 1
            return messagesStorage
        }
        var isRunning = true
        var hasOlder = false
        var isLoadingOlder = false
        var connection: ConnectionState = .ready
        var statusText: String? = "Working…"
        var onChange: ((ChatChange) -> Void)?
        var activity = ChatActivity()
        var onActivityChange: (() -> Void)?
        var liveStep: ToolLine? = nil
        var statusIsWorking: Bool { isRunning }
        func sendHidden(_ text: String, display: String?, goalResume: String?) {}
        var providerWait: String? = nil
        var displayFlags = DisplayFlags()
        func reasoningSeconds(messageId: String) -> [Int: Double] { [:] }
        var activityStore: ActivityStore? = nil
        var activityRuntimeId: String? = "rt-spy"
        func setActivityVisible(_ visible: Bool, openSubagent: String?) {}
        var hiddenTurnAnchor: String? = nil
        var revealedSteps: Set<String> = []
        func start() {}
        func stopObserving() {}
        func loadOlder() {}
        func send(_ text: String) {}
        func stop() {}
        func toolDetail(messageId: String, toolId: String) -> ToolDetail? {
            toolDetailCallCount += 1
            return ToolDetail(stdout: "ok", exitCode: 0, inlineDiff: "+ line")
        }
        func backgroundResult(_ messageId: String) -> String? {
            backgroundResultCallCount += 1
            return "Background report for \(messageId)"
        }
    }

    @Test func ch3ChatInputNoDuplicateBuildsPerFlushAndActivityTick() async throws {
        let spy = ActivitySpySession()
        // Build a 120-message history with 20 edit_file calls and 10 delegate_task calls.
        for i in 0..<60 {
            let t = epoch.addingTimeInterval(Double(i * 10))
            spy.messagesStorage.append(ChatMessage(id: "u-\(i)", role: .user, parts: [.text("Request \(i)")], timestamp: t, rowId: i * 2 + 1))
            var parts: [ChatPart] = [.text("Response \(i)")]
            if i < 20 {
                parts.append(.tool(ToolCall(id: "edit-\(i)", name: "patch", title: "Edit file", argsText: "{\"path\":\"a.swift\"}", summary: "edited", state: .done, durationSeconds: 0.1)))
            }
            if i < 10 {
                let args = "{\"tasks\":[{\"goal\":\"Research topic \(i)\"},{\"goal\":\"Verify topic \(i)\"}]}"
                parts.append(.tool(ToolCall(id: "del-\(i)", name: "delegate_task", title: "Delegate", argsText: args, summary: "done", state: .done, durationSeconds: 1.0)))
            }
            spy.messagesStorage.append(ChatMessage(id: "a-\(i)", role: .assistant, parts: parts, timestamp: t.addingTimeInterval(5), rowId: i * 2 + 2))
        }
        // Active streaming message + active subagent.
        spy.messagesStorage.append(ChatMessage(id: "u-live", role: .user, parts: [.text("Current task")], timestamp: epoch.addingTimeInterval(700), rowId: 200))
        var liveReply = ChatMessage(id: "a-live", role: .assistant, parts: [
            .tool(ToolCall(id: "del-live", name: "delegate_task", title: "Delegate",
                           argsText: "{\"tasks\":[{\"goal\":\"Live helper task\"}]}", summary: nil, state: .running, durationSeconds: nil)),
            .text("Streaming"),
        ], timestamp: epoch.addingTimeInterval(701), rowId: nil)
        liveReply.isStreaming = true
        spy.messagesStorage.append(liveReply)
        spy.activity.subagents = [SubagentProgress(id: "sub-1", goal: "Live helper task", status: .running,
                                                   taskCount: 1, taskIndex: 0,
                                                   startedAt: epoch.timeIntervalSince1970 + 701, updatedAt: epoch.timeIntervalSince1970 + 702)]

        let chat = ChatViewController(session: spy)
        let window = try windowHost()
        window.rootViewController = chat
        chat.loadViewIfNeeded()
        chat.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(50))

        // Reset counters after initial open, then trigger 1 activity tick with changed subagent progress.
        spy.messagesReadCount = 0
        spy.activity.subagents[0].summary = "Step 2 running"
        spy.activity.subagents[0].updatedAt += 1
        spy.onActivityChange?()
        let readsPerActivityTick = spy.messagesReadCount

        // Trigger 1 streaming delta flush while subagents are active.
        spy.messagesReadCount = 0
        spy.messagesStorage[spy.messagesStorage.count - 1].parts[1] = .text("Streaming more words")
        spy.messagesStorage[spy.messagesStorage.count - 1].revision += 1
        spy.onChange?(.updated(ids: ["a-live"]))
        await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
        let readsPerStreamFlush = spy.messagesReadCount

        window.isHidden = true
        print("[PROOF CH-3] readsPerActivityTick=\(readsPerActivityTick) readsPerStreamFlush=\(readsPerStreamFlush)")

        // On main, activityChanged() calls input() 3x (updateShelf + helperRebuildMessageIDs + activityRebuild -> >= 4 session.messages reads).
        // After fix, activityChanged() shares one input() (<= 2 session.messages reads).
        #expect(readsPerActivityTick <= 2, "CH-3: activityChanged() must share one input() snapshot (read session.messages \(readsPerActivityTick)x)")
        // On main, flush() calls input() 2x (activity.sessionChanged -> updateShelf + rebuildNewest -> >= 4 reads).
        #expect(readsPerStreamFlush <= 3, "CH-3: flush() must share one input() snapshot (read session.messages \(readsPerStreamFlush)x)")

        // Regression: updating an earlier system or assistant message while `a-live` streams must invalidate
        // `inputScanCache` even when `resolvedCache == nil` (as in every `ChatRoomSurface` group chat).
        final class RoomInputSpySession: ChatSessionModel, ChatRoomSurface, ChatBackgroundResultSource, ChatToolDetails {
            let title = "Team Room"
            let profile = "aurora"
            let head: JSONValue? = nil
            var messages: [ChatMessage] = []
            var isRunning = true
            var hasOlder = false
            var isLoadingOlder = false
            var connection: ConnectionState = .ready
            var statusText: String? = "Replying…"
            var onChange: ((ChatChange) -> Void)?
            var bgById: [String: String] = [:]
            var diffByToolId: [String: String] = [:]
            func start() {}
            func stopObserving() {}
            func loadOlder() {}
            func send(_ text: String) {}
            func stop() {}
            func backgroundResult(_ messageId: String) -> String? { bgById[messageId] }
            func toolDetail(messageId: String, toolId: String) -> ToolDetail? {
                diffByToolId[toolId].map { ToolDetail(stdout: "ok", exitCode: 0, inlineDiff: $0) }
            }
            // ChatRoomSurface
            let roomKey = "room-ch3"
            let roomName = "Team Room"
            let typing: [RoomTyping] = []
            let paused: [String] = []
            let roomRunning = true
            var replyTarget: GroupMessage? = nil
            var isEmptyRoom: Bool { messages.isEmpty }
            let memberNames = ["Aurora", "Nova"]
            let roomStatusLine = "Aurora is replying…"
            let undelivered: [String: String] = [:]
            let retrying: Set<String> = []
            let mentionChoices: [(tag: String, name: String, sender: ChatSender?)] = []
            let promptAsker: String? = nil
            var onRoomGone: ((String) -> Void)?
            var onChromeChange: (() -> Void)?
            func refusal(for text: String) -> RoomSendRefusal? { nil }
            func stopRoom() async -> Bool { true }
            func resumeAll() {}
            func retry(_ messageId: String) {}
            func deleteUndelivered(_ messageId: String) {}
            func mentionTag(for messageId: String) -> String? { nil }
            func entry(for messageId: String) -> GroupMessage? { nil }
            func replyHeader(_ entry: GroupMessage) -> String { "" }
        }
        let roomSpy = RoomInputSpySession()
        roomSpy.bgById["sys-earlier"] = "Initial background summary"
        roomSpy.messages = [
            ChatMessage(id: "sys-earlier", role: .system, parts: [.text("Background update")], timestamp: epoch, rowId: 1),
            ChatMessage(id: "a-earlier", role: .assistant, parts: [.text("Earlier reply")], timestamp: epoch.addingTimeInterval(5), rowId: 2),
            {
                var live = ChatMessage(id: "a-live", role: .assistant, parts: [.text("Streaming")], timestamp: epoch.addingTimeInterval(10), rowId: nil)
                live.isStreaming = true
                return live
            }(),
        ]
        let roomChat = ChatViewController(session: roomSpy)
        roomChat.loadViewIfNeeded()
        let beforeInput = roomChat.input()
        #expect(beforeInput.backgroundResults["sys-earlier"] == "Initial background summary")

        // Mutate earlier system & assistant messages while `a-live` is still streaming (resolvedCache is nil in rooms).
        roomSpy.bgById["sys-earlier"] = "Updated background summary"
        roomSpy.messages[0].revision += 1
        roomSpy.onChange?(.updated(ids: ["sys-earlier"]))
        let afterSysUpdate = roomChat.input()
        #expect(afterSysUpdate.backgroundResults["sys-earlier"] == "Updated background summary",
                "CH-3: .updated on earlier system message must invalidate inputScanCache even when resolvedCache == nil")

        roomSpy.diffByToolId["edit-earlier-new"] = "+ updated line"
        roomSpy.messages[1].parts.append(.tool(ToolCall(id: "edit-earlier-new", name: "patch", title: "Edit",
                                                        argsText: "{\"path\":\"b.swift\"}", summary: "edited",
                                                        state: .done, durationSeconds: 0.1)))
        roomSpy.messages[1].revision += 1
        roomSpy.onChange?(.updated(ids: ["a-earlier"]))
        let afterAssistantUpdate = roomChat.input()
        #expect(afterAssistantUpdate.diffs["edit-earlier-new"] == "+ updated line",
                "CH-3: .updated on earlier assistant message must invalidate inputScanCache even when resolvedCache == nil")
    }

    // MARK: - CH-4 (I-24, P1): ModelPrices O(Rows x Catalog) Dict Rebuild, Regex & Sync MainActor JSON Decode

    @Test func ch4ModelPricesIndexedLookupAndAsyncCacheWarm() async throws {
        // Build a realistic 1000-model openrouter + 6-provider catalog (1,720 total models).
        var costs: [String: [String: ModelsDevPrices.Cost]] = [:]
        for provider in ["openrouter", "anthropic", "openai", "google", "xai", "deepseek", "mistral"] {
            var map: [String: ModelsDevPrices.Cost] = [:]
            let count = provider == "openrouter" ? 1_000 : 120
            for i in 0..<count {
                map["vendor/model-\(provider)-\(i)"] = ModelsDevPrices.Cost(input: 1.5, output: 6.0, cache_read: 0.3, context: 200_000)
            }
            costs[provider] = map
        }
        let prices = ModelsDevPrices(costs: costs)
        let choices: [ModelChoice] = (0..<300).map { i in
            ModelChoice(id: "unknown-maker/custom-model-\(i)", name: "Custom \(i)", provider: "nous", providerName: "Nous")
        }
        let openRouterChoices: [ModelChoice] = (0..<100).map { i in
            ModelChoice(id: "vendor/model-openrouter-\(i)[1m]", name: "OR \(i)", provider: "openrouter", providerName: "OpenRouter")
        }
        let options = ModelOptions(providers: [
            ModelProviderRow(slug: "nous", name: "Nous", models: choices.map(\.id), aliases: [], capabilities: [:], authenticated: true),
            ModelProviderRow(slug: "openrouter", name: "OpenRouter", models: openRouterChoices.map(\.id), aliases: [], capabilities: [:], authenticated: true),
        ])

        let clock = ContinuousClock()
        let lookupDuration = clock.measure {
            for choice in choices {
                _ = ModelPanelModel.rowFact(choice, options: options, listed: prices)
            }
            for choice in openRouterChoices {
                _ = ModelPanelModel.rowFact(choice, options: options, listed: prices)
            }
        }
        let lookupMs = Double(lookupDuration.components.seconds) * 1000 + Double(lookupDuration.components.attoseconds) / 1e15

        // Verify ModelsDevCache.stored() does NOT synchronously decode disk JSON on @MainActor when cold.
        let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let diskFile = cachesDir.appendingPathComponent("models-dev-prices.json")
        let backupData = try? Data(contentsOf: diskFile)
        defer {
            if let backupData { try? backupData.write(to: diskFile, options: .atomic) }
            else { try? FileManager.default.removeItem(at: diskFile) }
        }
        let encoded = try #require(prices.encoded())
        try encoded.write(to: diskFile, options: .atomic)
        let coldCache = ModelsDevCache()
        let syncReadFromDiskOnColdMain = coldCache.stored() != nil

        print(String(format: "[PROOF CH-4] lookup400Rows=%.1fms syncDiskDecodeOnColdStored=%@",
                     lookupMs, syncReadFromDiskOnColdMain ? "YES" : "NO"))

        #expect(lookupMs < 40, "CH-4: 400 rowFact lookups against 1720-model catalog should take < 40ms (took \(String(format: "%.1f", lookupMs))ms)")
        #expect(!syncReadFromDiskOnColdMain, "CH-4: ModelsDevCache.stored() must not synchronously read/decode disk JSON on @MainActor")
    }

    // MARK: - CH-5 (I-25, P1): Mermaid 3x Layout, MainActor Rasterization & Unbounded Bitmap Cache

    @Test func ch5MermaidAsyncCardRenderAndByteBoundedCache() async throws {
        // Build a 40-node flowchart.
        var lines = ["flowchart LR"]
        for i in 1...40 {
            lines.append("    N\(i)[\"Node \(i) Processing Step\"] --> N\(i + 1)[\"Node \(i + 1) Output\"]")
        }
        let diagram = try #require(MermaidParser.parse(lines.joined(separator: "\n")))

        // 1. Byte cap check: render 10 large distinct diagrams (~12 MB each at scale 2 = 120 MB total).
        MermaidRenderer.clearCache()
        let traits = UITraitCollection(userInterfaceStyle: .light)
        for i in 0..<10 {
            let src = "flowchart LR\n    A\(i)[Start \(i)] --> B\(i)[End \(i)]"
            let d = try #require(MermaidParser.parse(src))
            _ = MermaidRenderer.renderImage(diagram: d, size: CGSize(width: 1000, height: 750), traits: traits, scale: 2)
        }
        let retainedLargeCount = MermaidRenderer.clearCache()

        // 2. MermaidCardView.configure must not synchronously rasterize on @MainActor on cold cache.
        MermaidRenderer.clearCache()
        let card = MermaidCardView(frame: CGRect(x: 0, y: 0, width: 360, height: 320))
        let clock = ContinuousClock()
        let configDur = clock.measure {
            card.configure(diagram, size: CGSize(width: 360, height: 320))
        }
        let configMs = Double(configDur.components.seconds) * 1000 + Double(configDur.components.attoseconds) / 1e15
        // Inspect whether configure synchronously populated imageView.image on a cold cache (proves sync MainActor raster).
        let imageView = Mirror(reflecting: card).children.first { $0.label == "imageView" }?.value as? UIImageView
        let rasterizedSyncOnMain = imageView?.image != nil

        // Wait for async render to land after fix.
        if !rasterizedSyncOnMain {
            _ = await waitUntil(timeout: .seconds(3)) { imageView?.image != nil }
        }

        print(String(format: "[PROOF CH-5] retainedLargeBitmaps=%d (12MB ea) cardConfigureMs=%.1fms syncRasterOnColdConfigure=%@",
                     retainedLargeCount, configMs, rasterizedSyncOnMain ? "YES" : "NO"))

        #expect(retainedLargeCount <= 3, "CH-5: Mermaid bitmap cache must obey <= 32MB byte cap (retained \(retainedLargeCount) x ~12MB bitmaps)")
        #expect(!rasterizedSyncOnMain, "CH-5: MermaidCardView.configure must offload cold bitmap rasterization off @MainActor")
    }

    // MARK: - CH-6 (I-26 Chat, P1): LostSends & QueueStash Clean-Flush Disk Rewrite / Priority Inversion

    @Test func ch6LostSendsAndQueueStashSkipCleanFlushWrites() throws {
        let base = FileManager.default.temporaryDirectory.appending(path: "ch6-io-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: base) }
        let acct = "acct-ch6"

        // Seed LostSends with 20 entries and flush once.
        let lostSeed = LostSends(base: base)
        for i in 0..<20 {
            lostSeed.note(accountId: acct, profile: "default", chatId: "chat-\(i)",
                          entry: LostSends.Entry(id: "m-\(i)", text: "Unsent message \(i)", at: epoch))
        }
        lostSeed.flush()
        let lostFile = LostSends.file(accountId: acct, base: base)
        let lostInodeBefore = (try FileManager.default.attributesOfItem(atPath: lostFile.path)[.systemFileNumber] as? NSNumber)?.uint64Value

        // Fresh instance loads from disk (clean, zero mutations), then calls flush().
        let lostClean = LostSends(base: base)
        #expect(lostClean.count(accountId: acct) == 20)
        lostClean.flush()
        let lostInodeAfter = (try FileManager.default.attributesOfItem(atPath: lostFile.path)[.systemFileNumber] as? NSNumber)?.uint64Value
        let lostRewroteOnCleanFlush = lostInodeBefore != lostInodeAfter

        // Seed QueueStash and flush once.
        let queueSeed = QueueStash(base: base)
        let owner = NSObject()
        _ = queueSeed.claim(accountId: acct, scope: "\(acct)|default|s1", owner: owner)
        queueSeed.update(accountId: acct, scope: "\(acct)|default|s1", profile: "default", owner: owner,
                         items: [QueuedMessage(id: "q1", text: "Queued item")], parked: true)
        queueSeed.flush()
        let queueFile = QueueStash.file(accountId: acct, base: base)
        let queueInodeBefore = (try FileManager.default.attributesOfItem(atPath: queueFile.path)[.systemFileNumber] as? NSNumber)?.uint64Value

        // Fresh instance loads from disk (clean, zero mutations), then calls flush().
        let queueClean = QueueStash(base: base)
        #expect(queueClean.items(accountId: acct, scope: "\(acct)|default|s1").count == 1)
        queueClean.flush()
        let queueInodeAfter = (try FileManager.default.attributesOfItem(atPath: queueFile.path)[.systemFileNumber] as? NSNumber)?.uint64Value
        let queueRewroteOnCleanFlush = queueInodeBefore != queueInodeAfter

        print("[PROOF CH-6] lostSendsRewroteOnCleanFlush=\(lostRewroteOnCleanFlush) queueStashRewroteOnCleanFlush=\(queueRewroteOnCleanFlush)")

        #expect(!lostRewroteOnCleanFlush, "CH-6: LostSends.flush() must short-circuit clean accounts instead of rewriting disk & blocking writer.sync")
        #expect(!queueRewroteOnCleanFlush, "CH-6: QueueStash.flush() must short-circuit clean accounts instead of rewriting disk & blocking writer.sync")
    }

    // MARK: - CH-7 (I-35, P2): Unbounded ModelCatalogCache & BlockView.prepareForReuse LinkChipView Leak

    @Test func ch7ModelCatalogCacheBoundAndBlockViewCancelsLinkChip() throws {
        // 1. ModelCatalogCache per-account LRU cap on runtimeSessionId scopes.
        let cache = ModelCatalogCache()
        let opts = ModelOptions(providers: [ModelProviderRow(slug: "openai", name: "OpenAI", models: ["gpt-5"], aliases: [], capabilities: [:])],
                                model: "gpt-5", provider: "openai")
        let globalKey = ModelCatalogCache.Key(account: "acct-ch7", profile: "default", scope: "global")
        cache.store(opts, for: globalKey)
        var runtimeKeys: [ModelCatalogCache.Key] = []
        for i in 0..<100 {
            let k = ModelCatalogCache.Key(account: "acct-ch7", profile: "default", scope: "rt-\(i)")
            runtimeKeys.append(k)
            cache.store(opts, for: k)
        }
        let retainedRuntime = runtimeKeys.filter { cache.raw($0) != nil }.count
        let globalKept = cache.raw(globalKey) != nil

        // 2. BlockView.prepareForReuse must reset LinkChipView (cancelling task and clearing url).
        let bv = BlockView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        let linkURL = URL(string: "https://example.com/article-ch7")!
        let placed = PlacedBlock(block: .linkChip(linkURL), frame: CGRect(x: 0, y: 0, width: 300, height: 64),
                                 textFrame: .zero, contentWidth: 300, contentHeight: 64, layoutWidth: nil, pieces: [], codeOpen: nil)
        bv.configure(placed, mine: false)
        let chipBefore = bv.heldLink(at: CGPoint(x: 40, y: 30))
        #expect(chipBefore == linkURL)
        bv.prepareForReuse()
        let chipAfterReuse = bv.heldLink(at: CGPoint(x: 40, y: 30))

        print("[PROOF CH-7] retainedRuntimeScopes=\(retainedRuntime)/100 globalKept=\(globalKept) linkChipURLAfterReuse=\(chipAfterReuse?.absoluteString ?? "nil")")

        #expect(retainedRuntime <= 16, "CH-7: ModelCatalogCache must evict ephemeral runtimeSessionId scopes to <= 16 per account (retained \(retainedRuntime))")
        #expect(globalKept, "CH-7: ModelCatalogCache must preserve 'global' scope")
        #expect(chipAfterReuse == nil, "CH-7: BlockView.prepareForReuse() must call chip?.reset() to cancel LinkChipView load")
    }

    // MARK: - CH-8 (I-35, P2): Unpaused Chat Animations & Sheet Timers on AppVisibility.didChange

    @Test func ch8VisibilityPausesChatAnimationsAndSheetTimers() throws {
        let window = try windowHost()
        let savedOverride = AppVisibility.shared.visibleOverride
        AppVisibility.shared.visibleOverride = true
        defer {
            AppVisibility.shared.visibleOverride = savedOverride
            window.isHidden = true
        }

        // 1. BlockView streaming glow animation.
        let bv = BlockView(frame: CGRect(x: 0, y: 0, width: 300, height: 80))
        let codeAttr = NSAttributedString(string: "let x = 1", attributes: [.font: style.code])
        let codePlaced = PlacedBlock(block: .code(label: "Swift", code: "let x = 1", text: codeAttr, lineCount: 1),
                                     frame: CGRect(x: 0, y: 0, width: 300, height: 60), textFrame: CGRect(x: 0, y: 0, width: 280, height: 40),
                                     contentWidth: 280, contentHeight: 40, layoutWidth: nil, pieces: [], codeOpen: nil)
        window.rootViewController?.view.addSubview(bv)
        bv.configure(codePlaced, mine: false)
        bv.setStreaming(true, key: "ch8-stream-\(UUID().uuidString)")
        let glowBeforeHide = bv.layer.animation(forKey: "glow") != nil

        // 2. ChatBaseCell spokenBar pulse animation.
        let baseCell = ChatBaseCell(style: .default, reuseIdentifier: nil)
        baseCell.frame = CGRect(x: 0, y: 0, width: 360, height: 60)
        window.rootViewController?.view.addSubview(baseCell)
        baseCell.setSpoken(true)
        let spokenBar = baseCell.contentView.subviews.first { $0.accessibilityIdentifier == "chat.spoken-bar" }
        let spokenPulseBeforeHide = spokenBar?.layer.animation(forKey: "pulse") != nil

        // 3. ThinkingCard 26 star twinkle animations.
        let thinking = ThinkingCard(frame: CGRect(x: 0, y: 0, width: 300, height: 100))
        window.rootViewController?.view.addSubview(thinking)
        thinking.layoutIfNeeded()
        let starLayers = Mirror(reflecting: thinking).children.first { $0.label == "stars" }?.value as? [CALayer] ?? []
        let twinklesBeforeHide = starLayers.filter { $0.animation(forKey: "twinkle") != nil }.count

        // 4. HelperStatusSheetViewController 1s repeating timer.
        let hooks = UpdatesSheetViewController.Hooks(
            stepPage: { _, _ in nil }, stepsPage: { _, _ in nil }, openFile: { _ in },
            reviewChanges: {}, openLink: { _, _ in }, menu: { _, _ in nil })
        let updatesVC = UpdatesSheetViewController(opened: UpdatesOpened(title: "Reports", subtitle: "", members: [], fingerprint: 0),
                                                   focus: nil, hooks: hooks)
        let helperSheet = HelperStatusSheetViewController(reports: updatesVC)
        window.rootViewController?.addChild(helperSheet)
        window.rootViewController?.view.addSubview(helperSheet.view)
        helperSheet.didMove(toParent: window.rootViewController)
        helperSheet.viewDidAppear(false)
        defer { helperSheet.viewDidDisappear(false); helperSheet.removeFromParent() }
        let helperTimerBefore = (Mirror(reflecting: helperSheet).children.first { $0.label == "timer" }?.value as? Timer)?.isValid == true

        // 5. ChatInfoList (ChatInfoSheet) 1s repeating timer.
        let spy = SpyChatSession()
        let infoVC = ChatInfoSheet.makeContent(model: spy, account: nil, modelName: "gpt-5")
        window.rootViewController?.addChild(infoVC)
        window.rootViewController?.view.addSubview(infoVC.view)
        infoVC.didMove(toParent: window.rootViewController)
        infoVC.viewDidAppear(false)
        defer { infoVC.viewDidDisappear(false); infoVC.removeFromParent() }
        let infoTimerBefore = (Mirror(reflecting: infoVC).children.first { $0.label == "ticker" }?.value as? Timer)?.isValid == true

        // Flip AppVisibility -> hidden!
        AppVisibility.shared.visibleOverride = false
        let glowWhileHidden = bv.layer.animation(forKey: "glow") != nil
        let spokenPulseWhileHidden = spokenBar?.layer.animation(forKey: "pulse") != nil
        let twinklesWhileHidden = starLayers.filter { $0.animation(forKey: "twinkle") != nil }.count
        let helperTimerWhileHidden = (Mirror(reflecting: helperSheet).children.first { $0.label == "timer" }?.value as? Timer)?.isValid == true
        let infoTimerWhileHidden = (Mirror(reflecting: infoVC).children.first { $0.label == "ticker" }?.value as? Timer)?.isValid == true

        // Flip AppVisibility -> visible again!
        AppVisibility.shared.visibleOverride = true
        let twinklesAfterResume = starLayers.filter { $0.animation(forKey: "twinkle") != nil }.count
        let helperTimerAfterResume = (Mirror(reflecting: helperSheet).children.first { $0.label == "timer" }?.value as? Timer)?.isValid == true
        let infoTimerAfterResume = (Mirror(reflecting: infoVC).children.first { $0.label == "ticker" }?.value as? Timer)?.isValid == true

        print("[PROOF CH-8] beforeHide(glow=\(glowBeforeHide), spoken=\(spokenPulseBeforeHide), stars=\(twinklesBeforeHide), helperT=\(helperTimerBefore), infoT=\(infoTimerBefore)) whileHidden(glow=\(glowWhileHidden), spoken=\(spokenPulseWhileHidden), stars=\(twinklesWhileHidden), helperT=\(helperTimerWhileHidden), infoT=\(infoTimerWhileHidden)) resumed(stars=\(twinklesAfterResume), helperT=\(helperTimerAfterResume), infoT=\(infoTimerAfterResume))")

        #expect(glowBeforeHide && !glowWhileHidden, "CH-8: BlockView streaming glow must pause when AppVisibility is hidden")
        #expect(spokenPulseBeforeHide && !spokenPulseWhileHidden, "CH-8: ChatBaseCell spokenBar pulse must pause when AppVisibility is hidden")
        #expect(twinklesBeforeHide == 26 && twinklesWhileHidden == 0 && twinklesAfterResume == 26, "CH-8: ThinkingCard 26 twinkles must pause when hidden and resume on visible")
        #expect(helperTimerBefore && !helperTimerWhileHidden && helperTimerAfterResume, "CH-8: HelperStatusSheetViewController timer must invalidate while hidden and restart on visible")
        #expect(infoTimerBefore && !infoTimerWhileHidden && infoTimerAfterResume, "CH-8: SessionInfoSheet ticker must invalidate while hidden and restart on visible")
    }

    // MARK: - CH-9 (I-35, P2): InlinePageWebView ContentRuleList Cache & Full Teardown

    @Test func ch9InlinePageWebViewTeardownRemovesUserScriptsAndRules() throws {
        let web = InlinePageWebView(html: "<!doctype html><html><body>Hello</body></html>") {}
        let scriptsBefore = web.configuration.userContentController.userScripts.count
        #expect(scriptsBefore >= 1)
        web.invalidate()
        let scriptsAfter = web.configuration.userContentController.userScripts.count

        print("[PROOF CH-9] userScriptsBeforeInvalidate=\(scriptsBefore) userScriptsAfterInvalidate=\(scriptsAfter)")

        #expect(scriptsAfter == 0, "CH-9: InlinePageWebView.invalidate() must remove all user scripts and content rule lists (left \(scriptsAfter))")
    }

    // MARK: - CH-10 (I-35, P2): HistoryAPI OpenClaw Empty-Page Cap

    @Test func ch10HistoryAPIOpenClawEmptyPageCap() async throws {
        let ocAccount = GatewayAccount(id: "http://127.0.0.1:9717|oc-ch10",
                                       baseURL: URL(string: "http://127.0.0.1:9717")!,
                                       kind: .openclaw, username: "oc", label: "oc", engine: .openclaw)
        let client = FakeGatewayClient(account: ocAccount)
        let pagesServed = Mutex<Int>(0)
        client.onRest { _, query in
            let offset = Int(query.first { $0.name == "offset" }?.value ?? "0") ?? 0
            let n = pagesServed.withLock { c -> Int in c += 1; return c }
            let hasMore = n < 25
            return encodeJSON([
                "session_id": "oc-empty-chat",
                "messages": [],
                "pagination": [
                    "limit": 50,
                    "offset": .number(Double(offset)),
                    "next_offset": .number(Double(offset + 50)),
                    "returned": 0,
                    "has_more": .bool(hasMore),
                ],
            ])
        }
        let req = HistoryRequest(storedSessionId: "oc-empty-chat", profile: nil, limit: 50, offset: 0)
        _ = try await HistoryAPI.fetch(client: client, request: req, features: nil)
        let fetched = pagesServed.withLock { $0 }

        print("[PROOF CH-10] openClawEmptyPagesFetched=\(fetched)/25")

        #expect(fetched <= 9, "CH-10: HistoryAPI.fetch must cap consecutive empty OpenClaw pages <= 8 skips (fetched \(fetched) pages)")
    }
}
