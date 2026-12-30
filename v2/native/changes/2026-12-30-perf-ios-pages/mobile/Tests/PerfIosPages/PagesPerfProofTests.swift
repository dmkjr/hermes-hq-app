// Phase 2 Lane E performance proof suite: Pages, Cron Inbox, Artifacts, Tasks, TileUpdates & DashboardReading.
// Fictional fixtures only. Proves each finding fails on main before fixing, and passes after fixing.

import Foundation
import Synchronization
import Testing
import UIKit
@testable import HermesHQNative

private nonisolated final class ConcurrencyTracker: Sendable {
    private let state = Mutex<(active: Int, peak: Int, total: Int)>((0, 0, 0))

    func enter() {
        state.withLock { s in
            s.active += 1
            s.total += 1
            if s.active > s.peak { s.peak = s.active }
        }
    }

    func leave() {
        state.withLock { s in s.active = max(0, s.active - 1) }
    }

    var peak: Int { state.withLock { $0.peak } }
    var total: Int { state.withLock { $0.total } }

    func reset() {
        state.withLock { s in s = (0, 0, 0) }
    }
}

private nonisolated final class PagesPerfFakeClient: GatewayClient, Sendable {
    let account: GatewayAccount
    private let rpcHandler: @Sendable (String, JSONValue) async throws -> JSONValue
    private let restHandler: @Sendable (String, String, [URLQueryItem], Data?) async throws -> Data

    init(
        accountId: String = "http://127.0.0.1:19850|perf-pages",
        rpc: @escaping @Sendable (String, JSONValue) async throws -> JSONValue = { _, _ in .object([:]) },
        rest: @escaping @Sendable (String, String, [URLQueryItem], Data?) async throws -> Data = { _, _, _, _ in Data("{}".utf8) }
    ) {
        self.account = GatewayAccount(
            id: accountId,
            baseURL: URL(string: "http://127.0.0.1:19850")!,
            kind: .password,
            username: "perf-pages",
            label: "Perf Fixture"
        )
        self.rpcHandler = rpc
        self.restHandler = rest
    }

    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        try await restHandler(method, path, query, body)
    }

    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
        try await rpcHandler(method, params)
    }

    func events() -> AsyncStream<GatewayEvent> { AsyncStream { _ in } }
    func connectionStates() -> AsyncStream<ConnectionState> { AsyncStream { $0.yield(.ready) } }
    var latestReady: JSONValue? { ["change_events": true] }
    func appDidBecomeActive() {}
    func appDidEnterBackground() {}
    func shutdown() {}
}

@MainActor private final class PerfPagesServices: PagesServices {
    let client: any GatewayClient
    var bots: [Bot]
    init(client: any GatewayClient, bots: [Bot] = []) {
        self.client = client
        self.bots = bots
    }
    var account: GatewayAccount? { client.account }
    var gateway: (any GatewayClient)? { client }
    var readOnlyGateway: Bool { false }
    func chat(for session: SessionSummary) -> ChatSessionModel { fatalError("unused") }
    var onSignOutPages: (() -> Void)?
}

@Suite(.serialized) @MainActor struct PagesPerfProofTests {
    private static func makeBot(_ id: String) -> Bot {
        Bot(id: id, name: id.capitalized, role: nil, preview: nil, lastActive: nil,
            isWorking: false, unread: false, pinned: false, pinOrder: nil, sectionName: nil,
            hidden: false, canonicalSessionId: nil, head: nil)
    }

    // MARK: I-5 (IP-1, P0): CronInbox bounded concurrency <=3, singleflight/factory dedup, -32601 short-circuit

    @Test func i5_cronInboxBoundedFanoutSingleflightAndUnsupportedSkip() async throws {
        let tracker = ConcurrencyTracker()
        let unsupportedMode = Mutex(false)
        let profiles = (0..<15).map { "bot-\($0)" }
        let client = PagesPerfFakeClient(rpc: { method, params in
            guard method == "inbox.list" else { return .object([:]) }
            tracker.enter()
            defer { tracker.leave() }
            try? await Task.sleep(for: .milliseconds(35))
            if unsupportedMode.withLock({ $0 }) {
                throw RPCError(code: -32601, message: "Method not found")
            }
            let p = params["profile"]?.string ?? "default"
            return .object([
                "items": .array([
                    .object([
                        "session_id": .string("s-\(p)"),
                        "job_id": .string("j-\(p)"),
                        "job_name": .string("Brief \(p)"),
                        "delivered_at": .number(1_760_000_000),
                        "preview": .string("Fixture"),
                        "unread": .bool(true),
                        "running": .bool(false),
                    ]),
                ]),
                "unread_count": .number(1),
            ])
        })

        // 1. Bounded concurrency <= 3 on multi-bot refresh
        let store = CronInboxStore(client: client)
        await store.refresh(profiles: profiles)
        let fanoutPeak = tracker.peak
        let fanoutTotal = tracker.total
        #expect(fanoutPeak <= 3, "I-5 fanout peak concurrency must be <=3 (got peak=\(fanoutPeak), total=\(fanoutTotal))")
        #expect(store.items.count == 15)

        // 2. Factory must not double-refresh before CronInboxView .task runs
        tracker.reset()
        MorePages.installInbox()
        let bots = profiles.map(Self.makeBot)
        let services = FakeAppServices()
        services.bots = bots
        let pages = PerfPagesServices(client: client, bots: bots)
        let ctx = MorePages.Context(services: services, pages: pages, client: client, account: client.account, makeChat: { _ in UIViewController() })
        let factory = try #require(MorePages.factories["inbox"])
        let vc = factory(ctx)
        _ = vc
        try? await Task.sleep(for: .milliseconds(200))
        let factoryAutoCalls = tracker.total
        #expect(factoryAutoCalls == 0, "I-5 factories[\"inbox\"] must not eagerly fire triggerRefresh before view .task (got \(factoryAutoCalls) eager RPCs)")

        // 3. -32601 unsupported short-circuit: 5 refreshes must NOT fire 5 * 15 = 75 RPCs
        tracker.reset()
        unsupportedMode.withLock { $0 = true }
        let oldStore = CronInboxStore(client: client)
        for _ in 0..<5 {
            await oldStore.refresh(profiles: profiles)
        }
        let unsupportedCalls = tracker.total
        #expect(oldStore.unsupported)
        #expect(unsupportedCalls <= 15, "I-5 -32601 unsupported gateway must short-circuit subsequent refreshes (got \(unsupportedCalls) RPCs across 5 refreshes)")
    }

    // MARK: I-6 (IP-2, P0): ArtifactCollector.loadSession maxPages cap + duplicate-page break + incremental offset

    @Test func i6_artifactsLoadSessionBoundedAndIncrementalOffset() async throws {
        let session = ArtifactSessionRow(id: "sess-long", profile: "default", title: "Long chat", preview: nil, messageCount: 5000, lastActive: 1000)

        // 1. Duplicate-page loop guard (stub always returns identical page of 100 messages)
        let dupPages = Mutex(0)
        let dupError: Error?
        do {
            _ = try await ArtifactCollector.loadSession(session) { _, limit, _ in
                let n = dupPages.withLock { c -> Int in c += 1; return c }
                if n > 35 { throw URLError(.cancelled) } // safety breaker on main
                let msgs = (0..<limit).map { i in
                    JSONValue.object([
                        "id": .string("dup-\(i)"),
                        "role": .string("assistant"),
                        "content": .string("Check https://example.com/report-\(i).pdf"),
                        "timestamp": .number(1000),
                    ])
                }
                return try JSONValue.object([
                    "messages": .array(msgs),
                    "pagination": .object(["limit": .number(Double(limit))]),
                ]).encoded()
            }
            dupError = nil
        } catch {
            dupError = error
        }
        let dupFetched = dupPages.withLock { $0 }
        #expect(dupError == nil && dupFetched <= 2, "I-6 duplicate-page loop must break cleanly (got pages=\(dupFetched), error=\(String(describing: dupError)))")

        // 2. Hard maxPages cap (<= 20) even when distinct pages keep arriving
        let distinctPages = Mutex(0)
        _ = try? await ArtifactCollector.loadSession(session) { _, limit, offset in
            let n = distinctPages.withLock { c -> Int in c += 1; return c }
            if n > 35 { throw URLError(.cancelled) }
            let msgs = (0..<limit).map { i in
                JSONValue.object([
                    "id": .string("m-\(offset + i)"),
                    "role": .string("assistant"),
                    "content": .string("Note \(offset + i)"),
                    "timestamp": .number(Double(1000 + offset + i)),
                ])
            }
            return try JSONValue.object([
                "messages": .array(msgs),
                "pagination": .object(["limit": .number(Double(limit))]),
            ]).encoded()
        }
        let distinctFetched = distinctPages.withLock { $0 }
        #expect(distinctFetched <= 20, "I-6 loadSession must cap pagination at <=20 pages (got \(distinctFetched) pages)")

        // 3. Incremental offset: adding 1 message to a 2000-message indexed chat must fetch from offset=2000 (1 page), not offset=0 (21 pages)
        let offsetsLog = Mutex<[Int]>([])
        let currentMsgCount = Mutex(2000)
        let client = PagesPerfFakeClient(rest: { _, path, query, _ in
            if path == ArtifactsStore.sessionsPath {
                let count = currentMsgCount.withLock { $0 }
                return try JSONValue.object([
                    "sessions": .array([
                        .object([
                            "id": .string("sess-inc"),
                            "profile": .string("default"),
                            "title": .string("Big Chat"),
                            "message_count": .number(Double(count)),
                            "last_active": .number(Double(count)),
                        ]),
                    ]),
                ]).encoded()
            }
            let offset = Int(query.first(where: { $0.name == "offset" })?.value ?? "0") ?? 0
            let limit = Int(query.first(where: { $0.name == "limit" })?.value ?? "100") ?? 100
            offsetsLog.withLock { $0.append(offset) }
            let total = currentMsgCount.withLock { $0 }
            let end = min(total, offset + limit)
            let msgs: [JSONValue] = offset < total ? (offset..<end).map { idx in
                let text = idx == 5 ? "See https://example.com/first.pdf"
                    : idx == 2000 ? "See https://example.com/newest.pdf"
                    : "Plain message \(idx)"
                return .object([
                    "id": .string("msg-\(idx)"),
                    "role": .string("assistant"),
                    "content": .string(text),
                    "timestamp": .number(Double(10_000 + idx)),
                ])
            } : []
            return try JSONValue.object([
                "messages": .array(msgs),
                "pagination": .object(["limit": .number(Double(limit))]),
            ]).encoded()
        })

        let store = ArtifactsStore(client: client, account: client.account, directory: nil, scope: "default")
        store.refresh(explicit: true)
        #expect(await eventually(.seconds(5)) { !store.refreshing && store.loaded != nil })
        #expect(store.artifacts.contains { $0.value == "https://example.com/first.pdf" })

        // Append 1 message (2000 -> 2001) and refresh
        offsetsLog.withLock { $0.removeAll() }
        currentMsgCount.withLock { $0 = 2001 }
        store.refresh(explicit: true)
        #expect(await eventually(.seconds(5)) { !store.refreshing && store.artifacts.contains { $0.value == "https://example.com/newest.pdf" } })
        let pass2Offsets = offsetsLog.withLock { $0 }
        #expect(pass2Offsets.count <= 2 && pass2Offsets.first == 2000,
                "I-6 +1 new message must incrementally fetch from offset=2000 (got \(pass2Offsets.count) pages starting at offset=\(pass2Offsets.first ?? -1))")
        #expect(store.artifacts.contains { $0.value == "https://example.com/first.pdf" },
                "I-6 incremental pass must preserve previously indexed artifacts")

        // 4. Regression: when session.messageCount (500) exceeds actual /messages rows returned (120),
        //    indexedMessageCount must track actual rows consumed (120, not 500), and compaction fallback
        //    (startOffset > 0 returning 0 rows) must re-read from offset=0 without missing new artifacts.
        let gapOffsets = Mutex<[Int]>([])
        let gapState = Mutex<(reportedCount: Int, actualRows: Int, compacted: Bool)>((500, 120, false))
        let gapClient = PagesPerfFakeClient(
            accountId: "http://127.0.0.1:19850|perf-pages-gap",
            rest: { _, path, query, _ in
                if path == ArtifactsStore.sessionsPath {
                    let s = gapState.withLock { $0 }
                    return try JSONValue.object([
                        "sessions": .array([
                            .object([
                                "id": .string("sess-gap"),
                                "profile": .string("default"),
                                "title": .string("Gap Chat"),
                                "message_count": .number(Double(s.reportedCount)),
                                "last_active": .number(Double(s.reportedCount)),
                            ]),
                        ]),
                    ]).encoded()
                }
                let offset = Int(query.first(where: { $0.name == "offset" })?.value ?? "0") ?? 0
                let limit = Int(query.first(where: { $0.name == "limit" })?.value ?? "100") ?? 100
                gapOffsets.withLock { $0.append(offset) }
                let s = gapState.withLock { $0 }
                let end = min(s.actualRows, offset + limit)
                let msgs: [JSONValue] = offset < s.actualRows ? (offset..<end).map { idx in
                    let text: String
                    if s.compacted {
                        text = idx == 79 ? "See https://example.com/after-compact.pdf" : "Compacted \(idx)"
                    } else if idx == 5 {
                        text = "See https://example.com/initial-gap.pdf"
                    } else if idx == 120 {
                        text = "See https://example.com/after-gap.pdf"
                    } else {
                        text = "Row \(idx)"
                    }
                    return .object([
                        "id": .string("g-\(s.compacted ? "c" : "n")-\(idx)"),
                        "role": .string("assistant"),
                        "content": .string(text),
                        "timestamp": .number(Double(20_000 + idx)),
                    ])
                } : []
                return try JSONValue.object([
                    "messages": .array(msgs),
                    "pagination": .object(["limit": .number(Double(limit))]),
                ]).encoded()
            }
        )
        let gapStore = ArtifactsStore(client: gapClient, account: gapClient.account, directory: nil, scope: "default")
        gapStore.refresh(explicit: true)
        #expect(await eventually(.seconds(5)) { !gapStore.refreshing && gapStore.loaded != nil })
        #expect(gapStore.artifacts.contains { $0.value == "https://example.com/initial-gap.pdf" })

        // Pass 2: reportedCount 500 -> 501, actualRows 120 -> 121. Must start at offset=120 (not 500) and find after-gap.pdf.
        gapOffsets.withLock { $0.removeAll() }
        gapState.withLock { $0 = (501, 121, false) }
        gapStore.refresh(explicit: true)
        #expect(await eventually(.seconds(5)) { !gapStore.refreshing && gapStore.artifacts.contains { $0.value == "https://example.com/after-gap.pdf" } })
        let gapPass2Offsets = gapOffsets.withLock { $0 }
        #expect(gapPass2Offsets == [120],
                "I-6 mismatch regression: Pass 2 must fetch from actual consumed offset=120, not session.messageCount=500 (got \(gapPass2Offsets))")
        #expect(gapStore.artifacts.contains { $0.value == "https://example.com/initial-gap.pdf" })

        // Pass 3: reportedCount 501 -> 502, compacted down to 80 actualRows.
        // Incremental fetch at offset=121 returns 0 rows -> must fall back to offset=0 and find after-compact.pdf.
        gapOffsets.withLock { $0.removeAll() }
        gapState.withLock { $0 = (502, 80, true) }
        gapStore.refresh(explicit: true)
        #expect(await eventually(.seconds(5)) { !gapStore.refreshing && gapStore.artifacts.contains { $0.value == "https://example.com/after-compact.pdf" } })
        let gapPass3Offsets = gapOffsets.withLock { $0 }
        #expect(gapPass3Offsets == [121, 0],
                "I-6 compaction fallback: 0 rows at offset=121 must fall back to offset=0 (got \(gapPass3Offsets))")
    }

    // MARK: I-30 (IP-9 + IP-10, P1): Bulk Tasks concurrency & coalesced updates + TileUpdates bounded parallel

    @Test func i30_tasksBulkFanoutCoalescedAndTileUpdatesParallel() async throws {
        let patchTracker = ConcurrencyTracker()
        let taskCount = 20
        let initialTasks: [JSONValue] = (0..<taskCount).map { i in
            .object([
                "id": .string("t-\(i)"),
                "rev": .number(1),
                "title": .string("Task \(i)"),
                "who": .string("me"),
                "status": .string("open"),
                "status_note": .string(""),
                "created_at": .string("2026-12-01T10:00:00Z"),
                "updated_at": .string("2026-12-01T10:00:00Z"),
            ])
        }
        let client = PagesPerfFakeClient(rest: { method, path, _, body in
            if method == "GET", path == TasksAPI.base {
                return try JSONValue.object(["rev": .number(1), "tasks": .array(initialTasks), "fields": .bool(true)]).encoded()
            }
            if method == "PATCH", path.hasPrefix(TasksAPI.base + "/") {
                patchTracker.enter()
                defer { patchTracker.leave() }
                try? await Task.sleep(for: .milliseconds(30))
                let id = String(path.dropFirst((TasksAPI.base + "/").count))
                let parsed = body.flatMap { try? JSONValue.parse($0) }
                let due = parsed?["due"]?.string ?? "2026-12-31"
                return try JSONValue.object([
                    "task": .object([
                        "id": .string(id),
                        "rev": .number(2),
                        "title": .string("Task \(id)"),
                        "who": .string("me"),
                        "status": .string("open"),
                        "status_note": .string(""),
                        "due": .string(due),
                        "created_at": .string("2026-12-01T10:00:00Z"),
                        "updated_at": .string("2026-12-30T10:00:00Z"),
                    ]),
                ]).encoded()
            }
            return Data("{}".utf8)
        })

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("tasks-perf-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = TasksStore(api: TasksAPI(client: client), account: client.account, directory: dir)
        await store.refresh(force: true)
        #expect(store.tasks.count == taskCount)

        var listChanges = 0
        store.onListChanged = { _ in listChanges += 1 }
        let ids = store.tasks.map(\.id)
        let ok = await store.reschedule(ids, to: Date(timeIntervalSince1970: 1_800_000_000))
        #expect(ok)
        let bulkPeak = patchTracker.peak
        #expect(bulkPeak <= 4, "I-30 bulk task reschedule peak concurrency must be <=4 (got peak=\(bulkPeak))")
        #expect(listChanges <= 4, "I-30 bulk task reschedule must coalesce onListChanged instead of 2*N storm (got \(listChanges) calls for \(taskCount) tasks)")

        // Part 2: TileUpdates.prefetch bounded concurrency <=3 & updateAll bounded parallel (not sequential waterfall)
        let listTracker = ConcurrencyTracker()
        let runTracker = ConcurrencyTracker()
        let tileProfiles = (0..<6).map { "tilebot-\($0)" }
        let tileClient = PagesPerfFakeClient(
            accountId: "http://127.0.0.1:19851|tiles-perf",
            rest: { method, path, query, _ in
                if method == "GET", path == JobsStore.listPath {
                    listTracker.enter()
                    defer { listTracker.leave() }
                    try? await Task.sleep(for: .milliseconds(40))
                    let profile = query.first(where: { $0.name == "profile" })?.value ?? "default"
                    return try JSONValue.object([
                        "jobs": .array([
                            .object([
                                "id": .string("job-\(profile)"),
                                "name": .string("Tile \(profile)"),
                                "prompt": .string("Update /tmp/\(profile).html"),
                                "enabled": .bool(true),
                                "schedule": .object(["kind": .string("cron"), "expr": .string("0 * * * *")]),
                            ]),
                        ]),
                    ]).encoded()
                }
                if method == "POST", path.hasSuffix("/trigger") {
                    runTracker.enter()
                    defer { runTracker.leave() }
                    try? await Task.sleep(for: .milliseconds(140))
                    return try JSONValue.object(["ok": .bool(true)]).encoded()
                }
                return Data("{}".utf8)
            }
        )

        let jobsStore = JobsStore(client: tileClient, account: tileClient.account, directory: nil)
        let prevJobs = JobsStore.current
        JobsStore.current = jobsStore
        defer { JobsStore.current = prevJobs }

        let pins = tileProfiles.map { profile in
            var pin = ArtifactPin(kind: .file, value: "/tmp/\(profile).html", label: "\(profile).html",
                                  profile: profile, sessionId: "s-\(profile)", sessionTitle: "Tile")
            pin.jobId = "job-\(profile)"
            return pin
        }

        _ = await TileUpdates.shared.prefetch(profiles: tileProfiles, accountId: tileClient.account.id, client: tileClient)
        let prefetchPeak = listTracker.peak
        #expect(prefetchPeak <= 3, "I-30 TileUpdates.prefetch peak concurrency must be <=3 (got \(prefetchPeak))")

        let start = ContinuousClock.now
        TileUpdates.shared.updateAll(pins, accountId: tileClient.account.id, client: tileClient, host: nil) { _ in }
        #expect(await eventually(.seconds(5)) { runTracker.total == 6 })
        let elapsedMs = Int(start.duration(to: .now).components.seconds * 1000)
            + Int(start.duration(to: .now).components.attoseconds / 1_000_000_000_000_000)
        let updateAllPeak = runTracker.peak
        #expect(updateAllPeak >= 2 && updateAllPeak <= 3,
                "I-30 TileUpdates.updateAll must run with bounded parallelism 2..3 (got peak=\(updateAllPeak), elapsed=\(elapsedMs)ms)")
    }

    // MARK: I-36 Pages part (P2): DashboardReading.watch respects PowerPolls/AppVisibility occlusion

    @Test func i36_dashboardReadingWatchSuspendsWhenOccluded() async throws {
        let loads = Mutex(0)
        let client = PagesPerfFakeClient(
            accountId: "http://127.0.0.1:19852|dash-perf",
            rest: { _, path, _, _ in
                if path == JobsStore.listPath {
                    loads.withLock { $0 += 1 }
                    return try JSONValue.object(["jobs": .array([])]).encoded()
                }
                return Data("{}".utf8)
            }
        )
        let pages = PerfPagesServices(client: client, bots: [Self.makeBot("default")])
        let pin = ArtifactPin(kind: .file, value: "hq-live:jobs", label: "Jobs",
                              profile: "default", sessionId: "s-dash", sessionTitle: "Dash")
        DashboardReading.allow(pin, account: client.account.id)
        defer { UserDefaults.standard.removeObject(forKey: "hq.dashboard.preview." + pin.id) }

        let activity = DashboardActivity()
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        activity.appear(in: scene) {}
        let reading = DashboardReading(pin, account: client.account.id, services: pages, activity: activity) { true }
        defer {
            reading.invalidate()
            AppVisibility.shared.visibleOverride = nil
            PowerState.shared.override = nil
        }

        let tilePath = FileManager.default.temporaryDirectory.appendingPathComponent("dash-\(UUID().uuidString).tile.json")
        defer { try? FileManager.default.removeItem(at: tilePath) }
        let tileJSON = #"{"cards":[{"kind":"metric","title":"Demo","value":"1"}],"seconds":30}"#
        try Data(tileJSON.utf8).write(to: tilePath)
        let fileClient = PagesPerfFakeClient(accountId: MediaContext.demoAccount)
        let filePages = PerfPagesServices(client: fileClient, bots: [Self.makeBot("default")])
        let filePin = ArtifactPin(kind: .file, value: tilePath.path, label: "perf.tile.json",
                                  profile: "default", sessionId: "s-file", sessionTitle: "Tile")
        DashboardReading.allow(filePin, account: MediaContext.demoAccount)
        let fileReading = DashboardReading(filePin, account: MediaContext.demoAccount, services: filePages, activity: activity) { true }
        defer { fileReading.invalidate() }

        var classifyCount = 0
        fileReading.didClassify = { classifyCount += 1 }

        // Start watch() while occluded: PowerPolls must suspend loads until visible again.
        AppVisibility.shared.visibleOverride = false
        let watchTask = Task { await fileReading.watch() }
        try? await Task.sleep(for: .milliseconds(500))
        let occludedLoads = classifyCount
        #expect(occludedLoads == 0, "I-36 DashboardReading.watch must suspend via PowerPolls when occluded (got \(occludedLoads) loads while occluded)")

        // Becoming visible resumes watch() cleanly and loads the tile document.
        AppVisibility.shared.visibleOverride = true
        let resumed = await eventually(.seconds(3)) { classifyCount >= 1 && fileReading.document?.seconds == 30 }
        #expect(resumed, "Expected DashboardReading.watch to resume and load once visible (classify=\(classifyCount), seconds=\(fileReading.document?.seconds ?? -1))")
        watchTask.cancel()
        await watchTask.value
    }
}
