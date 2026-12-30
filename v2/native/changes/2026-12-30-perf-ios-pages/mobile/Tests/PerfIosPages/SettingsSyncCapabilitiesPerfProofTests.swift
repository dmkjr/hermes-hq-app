// Phase 2 Lane E performance proof suite: SettingsSync, PushRegistrar, Proactivity/Composio/SpawnTree fan-out,
// PushFaceSaver off-main, Timers/Watchers occlusion pause, SettingsAdopted scoping, Capabilities/ManagedApps lifecycle,
// PluginWebPage reload cap, ServerIssueSweep empty-list skip & ChatPromptsController bounded receipts.
// Fictional fixtures only.

import Foundation
import Observation
import Synchronization
import Testing
import UIKit
import WebKit
@testable import HermesHQNative

private nonisolated final class SpyUserDefaults: UserDefaults, @unchecked Sendable {
    private let counter = Mutex(0)
    var dictionaryRepresentationCalls: Int { counter.withLock { $0 } }
    func resetCounter() { counter.withLock { $0 = 0 } }

    override func dictionaryRepresentation() -> [String: Any] {
        counter.withLock { $0 += 1 }
        return super.dictionaryRepresentation()
    }
}

private nonisolated final class FanoutCounter: Sendable {
    private let state = Mutex<(active: Int, peak: Int, total: Int)>((0, 0, 0))
    func enter() {
        state.withLock { s in
            s.active += 1
            s.total += 1
            if s.active > s.peak { s.peak = s.active }
        }
    }
    func leave() { state.withLock { $0.active = max(0, $0.active - 1) } }
    var peak: Int { state.withLock { $0.peak } }
    var total: Int { state.withLock { $0.total } }
    func reset() { state.withLock { $0 = (0, 0, 0) } }
}

private nonisolated final class StreamTrackingGatewayClient: GatewayClient, Sendable {
    let account = GatewayAccount(
        id: "http://127.0.0.1:19860|stream-track",
        baseURL: URL(string: "http://127.0.0.1:19860")!,
        kind: .password,
        username: "stream-track",
        label: "Stream Track"
    )
    private let streamState = Mutex<(active: Int, total: Int)>((0, 0))
    private let rpcCounter = Mutex<[String: Int]>([:])
    private let rpcHandler: @Sendable (String, JSONValue) async throws -> JSONValue
    private let restHandler: @Sendable (String, String, [URLQueryItem], Data?) async throws -> Data

    init(
        rpc: @escaping @Sendable (String, JSONValue) async throws -> JSONValue = { _, _ in .object([:]) },
        rest: @escaping @Sendable (String, String, [URLQueryItem], Data?) async throws -> Data = { _, _, _, _ in Data("{}".utf8) }
    ) {
        self.rpcHandler = rpc
        self.restHandler = rest
    }

    var activeEventStreams: Int { streamState.withLock { $0.active } }
    var totalEventStreams: Int { streamState.withLock { $0.total } }
    func rpcCount(_ method: String) -> Int { rpcCounter.withLock { $0[method] ?? 0 } }
    func resetRPCCounts() { rpcCounter.withLock { $0.removeAll() } }

    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data {
        try await restHandler(method, path, query, body)
    }

    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue {
        rpcCounter.withLock { $0[method, default: 0] += 1 }
        return try await rpcHandler(method, params)
    }

    func events() -> AsyncStream<GatewayEvent> {
        AsyncStream { continuation in
            self.streamState.withLock {
                $0.active += 1
                $0.total += 1
            }
            continuation.onTermination = { [weak self] _ in
                self?.streamState.withLock { $0.active = max(0, $0.active - 1) }
            }
        }
    }

    func connectionStates() -> AsyncStream<ConnectionState> { AsyncStream { $0.yield(.ready) } }
    var latestReady: JSONValue? { ["change_events": true] }
    func appDidBecomeActive() {}
    func appDidEnterBackground() {}
    func shutdown() {}
}

@MainActor private final class PollingCountingServices: AppServices {
    var account: GatewayAccount? = .botsTestAccount
    var bots: [Bot] = []
    var sessions: [SessionSummary] = []
    var connectionReads = 0
    private var _connection: ConnectionState = .ready
    var connection: ConnectionState {
        get { connectionReads += 1; return _connection }
        set { _connection = newValue }
    }
    var onBotsChange: (() -> Void)?
    var onSessionsChange: (() -> Void)?
    var onConnectionChange: (() -> Void)?
    func refreshBots() {}
    func refreshSessions() {}
    func chat(for bot: Bot) -> ChatSessionModel { UnavailableChat(title: bot.name, profile: bot.id, head: nil) }
    func chat(for session: SessionSummary) -> ChatSessionModel { UnavailableChat(title: session.title, profile: session.profile, head: nil) }
    func markRead(_ bot: Bot) {}
    func signOut() {}
}

@MainActor private final class SpawnPerfPages: PagesServices {
    let client: any GatewayClient
    var bots: [Bot]
    init(client: any GatewayClient, bots: [Bot]) { self.client = client; self.bots = bots }
    var account: GatewayAccount? { client.account }
    var gateway: (any GatewayClient)? { client }
    var readOnlyGateway: Bool { false }
    func chat(for session: SessionSummary) -> ChatSessionModel { fatalError("unused") }
    var onSignOutPages: (() -> Void)?
}

@Suite(.serialized) @MainActor struct SettingsSyncCapabilitiesPerfProofTests {
    private static func makeBot(_ id: String) -> Bot {
        Bot(id: id, name: id.capitalized, role: nil, preview: nil, lastActive: nil,
            isWorking: false, unread: false, pinned: false, pinOrder: nil, sectionName: nil,
            hidden: false, canonicalSessionId: nil, head: nil)
    }

    // MARK: I-7 (IP-4 / CE-1, P0): SettingsSync zero dictionaryRepresentation + zero self-echo; PushRegistrar migrateLedgers once

    @Test func i7_settingsSyncNoSelfEchoOrDictionarySnapshotAndPushMigrateOnce() async throws {
        let suite = "hq.tests.perf.i7.\(UUID().uuidString)"
        let spy = try #require(SpyUserDefaults(suiteName: suite))
        defer { spy.removePersistentDomain(forName: suite) }

        let sync = SettingsSync(library: false, accountId: "acct-i7", defaults: spy)
        defer { sync.close() }
        var syncChanges = 0
        sync.syncChanged = { syncChanges += 1 }
        spy.resetCounter()

        // 1. Writing an unrelated key must NOT invoke dictionaryRepresentation()
        spy.set("blob", forKey: "unrelated.cache.entry")
        try? await Task.sleep(for: .milliseconds(450))
        let unrelatedSnapshots = spy.dictionaryRepresentationCalls
        #expect(unrelatedSnapshots == 0, "I-7 unrelated UserDefaults write must trigger 0 dictionaryRepresentation() calls (got \(unrelatedSnapshots))")

        // 2. Writing a synced key must NOT invoke dictionaryRepresentation() AND must NOT self-echo via stamps write
        spy.resetCounter()
        spy.set("ink", forKey: "hqn.theme.skin")
        try? await Task.sleep(for: .milliseconds(800))
        let syncedSnapshots = spy.dictionaryRepresentationCalls
        #expect(syncChanges == 1, "I-7 synced write should publish once (got \(syncChanges))")
        #expect(syncedSnapshots == 0, "I-7 synced write must trigger 0 dictionaryRepresentation() calls and 0 self-echoes (got \(syncedSnapshots))")

        // 3. PushRegistrar.reconcileOwners must run migrateLedgers() once, NOT on every subsequent reconcile
        let pushSuite = "hq.tests.perf.i7.push.\(UUID().uuidString)"
        let pushSpy = try #require(SpyUserDefaults(suiteName: pushSuite))
        defer { pushSpy.removePersistentDomain(forName: pushSuite) }
        let registrar = PushRegistrar(defaults: pushSpy)
        registrar.reconcileOwners(["owner-a": { _, _, _ in (200, [:]) }])
        pushSpy.resetCounter()
        for _ in 0..<5 {
            registrar.reconcileOwners(["owner-a": { _, _, _ in (200, [:]) }])
        }
        let postMigrateSnapshots = pushSpy.dictionaryRepresentationCalls
        #expect(postMigrateSnapshots == 0, "I-7 PushRegistrar.reconcileOwners post-migration must call dictionaryRepresentation() 0 times (got \(postMigrateSnapshots) across 5 calls)")

        // 4. Cold-launch regression: pre-existing unstamped per-bot key discovered via updateProfiles()
        //    must be seeded as unstamped (0 spurious syncChanged pushes, remote newer value wins on adoptSynced),
        //    while a live BotMessageColour change on a newly discovered profile still stamps with now() and publishes.
        let coldSuite = "hq.tests.perf.i7.cold.\(UUID().uuidString)"
        let coldSpy = try #require(SpyUserDefaults(suiteName: coldSuite))
        defer { coldSpy.removePersistentDomain(forName: coldSuite) }
        let coldAcct = "acct-i7-cold-\(UUID().uuidString)"
        let samKey = BotMessageColour.key(account: coldAcct, profile: "sam")
        coldSpy.set("blue", forKey: samKey)

        let coldSync = SettingsSync(library: false, accountId: coldAcct, defaults: coldSpy)
        defer { coldSync.close() }
        var coldSyncChanges = 0
        coldSync.syncChanged = { coldSyncChanges += 1 }
        coldSpy.resetCounter()

        coldSync.updateProfiles(["sam"])
        coldSync.checkNow()
        #expect(coldSyncChanges == 0,
                "I-7 cold-launch updateProfiles() must seed pre-existing unstamped per-bot keys as unstamped without pushing (got \(coldSyncChanges) syncChanged)")
        #expect(coldSpy.dictionaryRepresentationCalls == 0)

        let remotePayload: JSONValue = .object([
            "hqn.botMessageColour.{account}.sam": .object([
                "at": .number(5_000_000),
                "v": .object(["s": .string("green")]),
            ]),
        ])
        coldSync.adoptSynced(remotePayload, merge: .firstContact, base: nil)
        #expect(coldSpy.string(forKey: samKey) == "green",
                "I-7 cold-launch unstamped per-bot key must let remote newer value win instead of being stamped with now()")

        // Live local write for a brand-new profile before updateProfiles() must still be noted synchronously and publish.
        let veraKey = BotMessageColour.key(account: coldAcct, profile: "vera")
        coldSpy.set("coral", forKey: veraKey)
        NotificationCenter.default.post(name: BotMessageColour.didChange, object: nil, userInfo: ["profile": "vera"])
        coldSync.updateProfiles(["vera"])
        coldSync.checkNow()
        #expect(coldSyncChanges == 1,
                "I-7 live BotMessageColour write must still note key synchronously and publish via checkNow() (got \(coldSyncChanges))")
    }

    // MARK: I-13 (IP-6, P0): ProactivityRowCache 404 negative cache + <=3 fanout, Together.run <=3, SpawnTree <=3 & 404 stop

    @Test func i13_boundedBotFanoutProactivity404NegativeCacheAndSpawnTree404Stop() async throws {
        // 1. ProactivityRowCache: 15 bots returning 404 -> peak <=3 AND 2nd refresh at +20s hits 404 negative cache (0 new calls)
        let proCounter = FanoutCounter()
        let proClient = StreamTrackingGatewayClient(rest: { _, _, _, _ in
            proCounter.enter()
            defer { proCounter.leave() }
            try? await Task.sleep(for: .milliseconds(25))
            throw httpError(404, "Not Found")
        })
        let cache = ProactivityRowCache()
        let bots15 = (0..<15).map { "pbot-\($0)" }
        let acct = "pro-perf-\(UUID().uuidString)"
        let t0 = Date()
        await cache.refresh(proClient, account: acct, profiles: bots15, now: t0)
        let proPeak = proCounter.peak
        let proFirstTotal = proCounter.total
        await cache.refresh(proClient, account: acct, profiles: bots15, now: t0.addingTimeInterval(20))
        let proSecondDelta = proCounter.total - proFirstTotal
        #expect(proPeak <= 3, "I-13 ProactivityRowCache peak concurrency must be <=3 (got \(proPeak))")
        #expect(proSecondDelta == 0, "I-13 ProactivityRowCache 404 negative cache must suppress re-fetches at +20s (got \(proSecondDelta) calls)")

        // 2. ComposioModel Together.run: 15 jobs -> peak concurrency <= 3
        let togetherCounter = FanoutCounter()
        _ = await Together.run(bots15) { _ in
            togetherCounter.enter()
            defer { togetherCounter.leave() }
            try? await Task.sleep(for: .milliseconds(25))
            return true
        }
        #expect(togetherCounter.peak <= 3, "I-13 Together.run peak concurrency must be <=3 (got \(togetherCounter.peak))")

        // 3. SpawnTreeModel: 12 bots returning 404 -> peak concurrency <=3 AND poll loop stops on .older (no repeated 404 polling)
        let spawnCounter = FanoutCounter()
        let spawnClient = StreamTrackingGatewayClient(rpc: { method, _ in
            guard method == "delegation.status" else { return .object([:]) }
            spawnCounter.enter()
            defer { spawnCounter.leave() }
            try? await Task.sleep(for: .milliseconds(20))
            throw RPCError(code: -32601, message: "Method not found")
        })
        let spawnBots = (0..<12).map { Self.makeBot("sbot-\($0)") }
        let services = FakeAppServices()
        services.bots = spawnBots
        let pages = SpawnPerfPages(client: spawnClient, bots: spawnBots)
        let ctx = MorePages.Context(services: services, pages: pages, client: spawnClient, account: spawnClient.account, makeChat: { _ in UIViewController() })
        let spawnModel = SpawnTreeModel(context: ctx)
        spawnModel.errorInterval = .milliseconds(40)
        spawnModel.appear()
        try? await Task.sleep(for: .milliseconds(350))
        spawnModel.disappear()
        let spawnPeak = spawnCounter.peak
        let spawnTotal = spawnCounter.total
        #expect(spawnModel.load == .older)
        #expect(spawnPeak <= 3, "I-13 SpawnTreeModel peak concurrency must be <=3 (got \(spawnPeak))")
        #expect(spawnTotal == 12, "I-13 SpawnTreeModel must stop polling once load == .older (got \(spawnTotal) RPCs for 12 bots)")
    }

    // MARK: I-26 Lane E (IP-17, P1): PushFaceSaver offloads large roster off MainActor

    @Test func i26_pushFaceSaverOffloadsLargeRosterOffMainActor() async throws {
        let faces = BotFaces()
        let account = "pushface-perf-\(UUID().uuidString)"
        defer { PushFaces.remove(account: account) }
        let hub = NotificationHub()
        let saver = PushFaceSaver(hub: hub, faces: faces, currentAccount: { account })
        let bots = (0..<20).map { Self.makeBot("face-\($0)") }

        saver.save(bots, account: account)
        let syncIdle = saver.isIdle
        let savedSynchronously = bots.filter { PushFaces.face(account: account, profile: $0.id) != nil }.count
        #expect(!syncIdle && savedSynchronously <= 4,
                "I-26 PushFaceSaver.save with 20 bots must offload work off MainActor instead of rendering/writing all synchronously (syncIdle=\(syncIdle), savedSync=\(savedSynchronously)/20)")
        #expect(await eventually(.seconds(10)) { saver.isIdle })
        let savedFinal = bots.filter { PushFaces.face(account: account, profile: $0.id) != nil }.count
        #expect(savedFinal == 20, "I-26 PushFaceSaver must still finish saving all 20 faces asynchronously (got \(savedFinal)/20)")
    }

    // MARK: I-31 Lane E (IP-11, P1): Expired ApprovalDockCard, Occluded BotInfoController, GatewayActionRun & ConnectorLogsModel

    @Test func i31_timersAndWatchersPauseWhenOccludedAndStopOnExpiry() async throws {
        defer { AppVisibility.shared.visibleOverride = nil }

        // 1. ApprovalDockCard with expired == true must NOT keep ticking 1 Hz timer
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let host = UIViewController()
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }

        let dock = ApprovalDockCard(frame: CGRect(x: 0, y: 80, width: 350, height: 220))
        var expiryReads = 0
        dock.expiryLabel = { _ in expiryReads += 1; return ApprovalExpiry.expired }
        host.view.addSubview(dock)
        let expiredRow = ApprovalCardRow(
            id: "exp-1", stackExpired: true, command: "echo hi", description: "", showsDescription: false,
            position: 1, total: 1, allowSession: false, allowAlways: false, expired: true,
            answering: nil, leaving: false, clockKey: "k", firstSeen: Date()
        )
        dock.update(expiredRow)
        let readsAfterUpdate = expiryReads
        try? await Task.sleep(for: .milliseconds(1300))
        let expiredTicks = expiryReads - readsAfterUpdate
        dock.removeFromSuperview()
        #expect(expiredTicks == 0, "I-31 expired ApprovalDockCard must not run 1 Hz timer (got \(expiredTicks) ticks)")

        // 2. BotInfoController must not poll services.connection every 1s when occluded
        AppVisibility.shared.visibleOverride = false
        let botServices = PollingCountingServices()
        let bot = Self.makeBot("otto")
        botServices.bots = [bot]
        let botVC = BotInfoController(botId: bot.id, fallback: bot, services: botServices)
        botVC.loadViewIfNeeded()
        botVC.viewWillAppear(false)
        let readsAfterAppear = botServices.connectionReads
        try? await Task.sleep(for: .milliseconds(1300))
        let occludedBotPolls = botServices.connectionReads - readsAfterAppear
        botVC.viewDidDisappear(false)
        #expect(occludedBotPolls == 0, "I-31 BotInfoController must not poll connection at 1 Hz while occluded (got \(occludedBotPolls) polls)")

        // 3. GatewayActionRun must suspend stalled polling while occluded
        let actionPolls = Mutex(0)
        let run = GatewayActionRun { _ in
            actionPolls.withLock { $0 += 1 }
            return GatewayActionStatus(name: "restart", running: true, exitCode: nil, lines: [])
        }
        run.interval = .milliseconds(40)
        run.patience = .milliseconds(80)
        AppVisibility.shared.visibleOverride = true
        run.start { "restart" }
        #expect(await eventually(.seconds(2)) { run.phase == .stalled })
        AppVisibility.shared.visibleOverride = false
        try? await Task.sleep(for: .milliseconds(60))
        let beforeOccluded = actionPolls.withLock { $0 }
        try? await Task.sleep(for: .milliseconds(300))
        let occludedActionPolls = actionPolls.withLock { $0 } - beforeOccluded
        run.reset()
        #expect(occludedActionPolls == 0, "I-31 GatewayActionRun must pause while occluded (got \(occludedActionPolls) polls)")

        // 4. ConnectorLogsModel must pause when AppVisibility.shared.visibleOverride == false
        let logPolls = Mutex(0)
        let logClient = StreamTrackingGatewayClient(rest: { _, _, _, _ in
            logPolls.withLock { $0 += 1 }
            return try JSONValue.object(["lines": .array([.string("line 1")])]).encoded()
        })
        let capStore = CapabilitiesStore(client: logClient)
        let capServices = CapabilitiesFakeServices(capStore)
        let capModel = CapabilitiesModel(services: capServices, profile: "default", tab: .connectors)
        let server = McpServer(name: "demo", transport: "stdio", enabled: true, source: "config", plugin: nil, status: "connected", tools: 1)
        let pageModel = ConnectorPageModel(parent: capModel, server: server)
        let logsModel = ConnectorLogsModel(page: pageModel)
        AppVisibility.shared.visibleOverride = false
        logsModel.start()
        try? await Task.sleep(for: .milliseconds(250))
        logsModel.stop()
        let occludedLogPolls = logPolls.withLock { $0 }
        #expect(occludedLogPolls == 0, "I-31 ConnectorLogsModel must pause when AppVisibility is occluded (got \(occludedLogPolls) polls)")
    }

    // MARK: I-33 Lane E (IP-13 + IP-16, P1): SettingsAdopted scoped + Capabilities/ManagedApps stream cleanup & error TTL & single rejoin

    @Test func i33_settingsAdoptedScopedAndCapabilitiesManagedLifecycle() async throws {
        // 1. SettingsAdopted.refresh(keys:) must fire ONLY the owning notification, not all 15
        let allNames: [Notification.Name] = [
            IntroSplash.didChange, FileBrowserPref.didChange, MessageReactionsPref.didChange,
            ToolCallSettings.didChange, KanbanTabOverride.didChange, AttachmentLimit.didChange,
            TalkController.readRepliesAloudChanged, TalkController.engineChanged, MicButtonMode.didChange,
            PhoneVoiceChoice.changed, WordFixes.changed, ArtifactPins.viewChanged,
            WorkingRing.didChange, UsageBarDirection.didChange, SuggestMessagePreference.didChange,
        ]
        var fired: [Notification.Name] = []
        let tokens = allNames.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { _ in
                MainActor.assumeIsolated { fired.append(name) }
            }
        }
        defer { tokens.forEach(NotificationCenter.default.removeObserver) }

        SettingsAdopted.refresh(keys: ["hqn.workingRing"])
        #expect(fired == [WorkingRing.didChange],
                "I-33 SettingsAdopted.refresh([hqn.workingRing]) must post only WorkingRing.didChange (posted \(fired.count) notifications)")

        // 2. CapabilitiesModel + ManagedAppsModel must not leak GatewayClient.events streams after dealloc
        let streamClient = StreamTrackingGatewayClient(rpc: { method, _ in
            if method == "connectors.list" { return ["available": false] }
            if method == "mcp.servers.list" { return ["servers": []] }
            if method == "mcp.servers.status" { return ["servers": []] }
            return .object([:])
        })
        do {
            let store = CapabilitiesStore(client: streamClient)
            let services = CapabilitiesFakeServices(store)
            let model = CapabilitiesModel(services: services, profile: "ivy", tab: .plugins)
            model.appear()
            try? await Task.sleep(for: .milliseconds(50))
        }
        try? await Task.sleep(for: .milliseconds(100))
        let leakedStreams = streamClient.activeEventStreams
        #expect(leakedStreams == 0, "I-33 CapabilitiesModel + ManagedAppsModel dealloc must close all event streams (leaked=\(leakedStreams))")

        // 3. ManagedAppsModel.load() on .unavailable must apply error TTL (not fire 8 RPCs across 2 immediate calls)
        streamClient.resetRPCCounts()
        let managed = ManagedAppsModel(client: streamClient, profile: "ivy")
        defer { managed.stopListening() }
        await managed.reload()
        #expect(managed.phase == .unavailable)
        let afterFirst = streamClient.rpcCount("connectors.list")
        managed.load()
        try? await Task.sleep(for: .milliseconds(100))
        let afterSecond = streamClient.rpcCount("connectors.list")
        #expect(afterSecond == afterFirst,
                "I-33 ManagedAppsModel.load() must respect TTL on .unavailable (connectors.list count \(afterFirst) -> \(afterSecond))")

        // 4. ConnectAppsListController must call capabilities.disappear() on viewDidDisappear (0 leaked streams)
        let listStreamClient = StreamTrackingGatewayClient(rpc: { method, _ in
            if method == "connectors.list" { return ["available": false] }
            if method == "mcp.servers.list" { return ["servers": []] }
            if method == "mcp.servers.status" { return ["servers": []] }
            return .object([:])
        })
        let listStore = CapabilitiesStore(client: listStreamClient)
        let listServices = CapabilitiesFakeServices(listStore)
        let listVC = ConnectAppsListController(services: listServices, profile: "ivy")
        listVC.loadViewIfNeeded()
        listVC.viewWillAppear(false)
        try? await Task.sleep(for: .milliseconds(50))
        listVC.viewDidDisappear(false)
        try? await Task.sleep(for: .milliseconds(80))
        let remainingAfterDisappear = listStreamClient.activeEventStreams
        #expect(remainingAfterDisappear == 0,
                "I-33 ConnectAppsListController.viewDidDisappear must stop CapabilitiesModel streams/pollers (active=\(remainingAfterDisappear))")
    }

    // MARK: I-36 Lane E (IP-21 + IP-23, P2): PluginWebPage reload cap, ServerIssueSweep skip empty mcpStatus, ChatPromptsController bounded receipts

    @Test func i36_pluginWebReloadCapAndServerIssueSweepSkipsEmptyMcpStatus() async throws {
        // 1. PluginWebPageController: 5 consecutive webViewWebContentProcessDidTerminate calls must cap auto-reloads <=2
        let bundleLoads = Mutex(0)
        let pluginClient = StreamTrackingGatewayClient(rest: { _, path, _, _ in
            if path.contains("dist/index.js") {
                bundleLoads.withLock { $0 += 1 }
                return Data("window.__hqRegisterPlugin && window.__hqRegisterPlugin({});".utf8)
            }
            return Data("{}".utf8)
        })
        let page = PluginDashboardPage(
            name: "perf-plugin", label: "Perf Plugin", description: "", icon: "Sparkles",
            tabPath: "/perf-plugin", entry: "dist/index.js", css: nil, hasAPI: false, source: "user", version: "0.1.0"
        )
        let controller = PluginWebPageController(page: page, profile: "default", botName: "Hermes", client: pluginClient, services: nil)
        controller.loadViewIfNeeded()
        try? await Task.sleep(for: .milliseconds(200))
        let initialLoads = bundleLoads.withLock { $0 }
        let dummyWeb = WKWebView(frame: .zero)
        for _ in 0..<5 {
            controller.webViewWebContentProcessDidTerminate(dummyWeb)
            try? await Task.sleep(for: .milliseconds(60))
        }
        let reloadCount = bundleLoads.withLock { $0 } - initialLoads
        #expect(reloadCount <= 2,
                "I-36 PluginWebPageController must cap webViewWebContentProcessDidTerminate auto-reloads to <=2 (got \(reloadCount) reloads)")
        if case .failed = controller.state.phase {
            // expected error UI state after cap exceeded
        } else {
            Issue.record("I-36 PluginWebPageController must transition to .failed after reload cap exceeded (got \(controller.state.phase))")
        }

        // 2. ServerIssueSweep: 5 bots with empty mcp.servers.list must make 0 mcp.servers.status calls
        let sweepClient = StreamTrackingGatewayClient(
            rpc: { method, _ in
                if method == "profiles.list" {
                    let rows = (0..<5).map { i -> JSONValue in
                        .object(["name": .string("sbot-\(i)"), "display_name": .string("Bot \(i)"), "is_default": .bool(i == 0)])
                    }
                    return .object(["profiles": .array(rows)])
                }
                if method == "mcp.servers.list" { return ["servers": []] }
                if method == "mcp.servers.status" { return ["servers": []] }
                return .object([:])
            }
        )
        let cacheDir = FileManager.default.temporaryDirectory.appendingPathComponent("sweep-perf-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: cacheDir) }
        let parent = LiveChatSession(
            client: sweepClient, account: sweepClient.account, profile: "sbot-0", storedSessionId: "s-sweep",
            title: "Sweep", head: nil, cache: TranscriptCache(root: cacheDir), resolveSessionId: nil, frameMode: .manual
        )
        let appModel = AppModel(testingThreadParent: parent, cacheDirectory: cacheDir)
        appModel.botStore?.start()
        await appModel.botStore?.refresh()
        #expect(appModel.bots.count == 5)
        let sweepStore = CapabilitiesStore(client: sweepClient)
        let sweep = ServerIssueSweep()
        sweep.start(model: appModel, store: sweepStore)
        sweep.sweep()
        #expect(await eventually(.seconds(5)) { sweepClient.rpcCount("mcp.servers.list") == 5 })
        let statusCalls = sweepClient.rpcCount("mcp.servers.status")
        #expect(statusCalls == 0,
                "I-36 ServerIssueSweep must skip mcp.servers.status when mcp.servers.list is empty (got \(statusCalls) status calls for 5 empty bots)")
        appModel.botStore?.stop()

        // 3. ChatPromptsController.receiptsByScope must evict oldest scopes beyond 64 (LRU bound)
        let receiptClient = PromptFakeClient()
        let receiptCacheDir = FileManager.default.temporaryDirectory.appendingPathComponent("receipts-perf-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: receiptCacheDir) }
        let receiptCache = TranscriptCache(root: receiptCacheDir)
        let uniquePrefix = "perf-scope-\(UUID().uuidString)-"
        func makeController(scopeIndex: Int) -> (ServerRequestCenter, LiveChatSession, ChatViewController, ChatPromptsController) {
            let center = ServerRequestCenter(client: receiptClient, autoStart: false, enabled: true)
            let live = LiveChatSession(
                client: receiptClient, account: receiptClient.account, profile: "default",
                storedSessionId: "\(uniquePrefix)\(scopeIndex)", title: "Chat \(scopeIndex)",
                head: nil, cache: receiptCache, resolveSessionId: nil, frameMode: .manual
            )
            live.runtimeSessionId = "rt-\(scopeIndex)"
            live.attachPrompts(center)
            let chat = ChatViewController(session: live)
            let ctrl = ChatPromptsController(chat: chat, prompting: live)
            return (center, live, chat, ctrl)
        }
        for i in 0..<72 {
            let (center, live, chat, ctrl) = makeController(scopeIndex: i)
            center.receive(GatewayEvent(
                type: LocalEvent.openRequests, sessionId: "rt-\(i)", seq: nil,
                payload: ["ids": [], "pending_approval": ["request_id": .string("req-\(i)"), "command": .string("echo \(i)"), "choices": ["once", "deny"]]]
            ))
            ctrl.refresh()
            center.receive(GatewayEvent(
                type: LocalEvent.openRequests, sessionId: "rt-\(i)", seq: nil,
                payload: ["ids": []]
            ))
            ctrl.refresh()
            ctrl.uninstall()
            center.shutdown()
            withExtendedLifetime((live, chat)) {}
        }
        let (c0, l0, chat0, ctrl0) = makeController(scopeIndex: 0)
        let retainedOldest = ctrl0.rowsInput?.receipts.count ?? 0
        ctrl0.uninstall(); c0.shutdown()
        withExtendedLifetime((l0, chat0)) {}
        let (c71, l71, chat71, ctrl71) = makeController(scopeIndex: 71)
        let retainedNewest = ctrl71.rowsInput?.receipts.count ?? 0
        ctrl71.uninstall(); c71.shutdown()
        withExtendedLifetime((l71, chat71)) {}
        #expect(retainedOldest == 0 && retainedNewest == 1,
                "I-36 ChatPromptsController.receiptsByScope must cap at <=64 scopes (oldest retained=\(retainedOldest), newest retained=\(retainedNewest))")
    }
}
