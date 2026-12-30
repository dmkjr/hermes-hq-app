// Phase 2 Lane E performance proof suite: Composio catalog & ConnectAppsList (I-12),
// Marketplace / Formatters / TelegramQR / ShareSender (I-34), and SVGLogo / LogoStores (I-36).
// Fictional fixtures only.

import Foundation
import Network
import Observation
import Synchronization
import Testing
import UIKit
@testable import HermesHQNative

/// Local loopback HTTP server for zero-external-network singleflight & negative-cache testing of logo stores.
private nonisolated final class LoopbackLogoServer: @unchecked Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "hq.tests.loopback-logo")
    private let state = Mutex<(hits: [String: Int], port: UInt16)>(([:], 0))
    private let svgBody: Data

    init() async throws {
        svgBody = Data(##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#2266cc"/></svg>"##.utf8)
        listener = try NWListener(using: .tcp, on: .any)
        let readyPort: UInt16 = try await withCheckedThrowingContinuation { continuation in
            let resumed = Mutex(false)
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    if let port = self.listener.port?.rawValue,
                       resumed.withLock({ let ok = !$0; $0 = true; return ok }) {
                        continuation.resume(returning: port)
                    }
                case .failed(let error):
                    if resumed.withLock({ let ok = !$0; $0 = true; return ok }) {
                        continuation.resume(throwing: error)
                    }
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] conn in
                self?.handle(conn)
            }
            listener.start(queue: queue)
        }
        state.withLock { $0.port = readyPort }
    }

    var baseURL: URL {
        let port = state.withLock { $0.port }
        return URL(string: "http://127.0.0.1:\(port)")!
    }

    func hits(for pathSubstring: String) -> Int {
        state.withLock { s in s.hits.filter { $0.key.contains(pathSubstring) }.values.reduce(0, +) }
    }

    func stop() { listener.cancel() }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        conn.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, _, _ in
            guard let self, let data, let text = String(data: data, encoding: .utf8) else {
                conn.cancel()
                return
            }
            let firstLine = text.split(separator: "\r\n").first ?? ""
            let parts = firstLine.split(separator: " ")
            let path = parts.count >= 2 ? String(parts[1]) : "/"
            self.state.withLock { $0.hits[path, default: 0] += 1 }

            // Delay slightly so concurrent callers overlap cleanly in flight
            self.queue.asyncAfter(deadline: .now() + .milliseconds(80)) {
                let response: Data
                if path.contains("missing") {
                    response = Data("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8)
                } else {
                    let header = "HTTP/1.1 200 OK\r\nContent-Type: image/svg+xml\r\nContent-Length: \(self.svgBody.count)\r\nConnection: close\r\n\r\n"
                    response = Data(header.utf8) + self.svgBody
                }
                conn.send(content: response, completion: .contentProcessed { _ in conn.cancel() })
            }
        }
    }
}

private nonisolated final class ComposioPagesStub: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) static var requestCount = 0
    nonisolated(unsafe) static var totalPages = 50
    nonisolated(unsafe) static var delayMs = 0

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let (count, pages, delay) = Self.lock.withLock { () -> (Int, Int, Int) in
            Self.requestCount += 1
            return (Self.requestCount, Self.totalPages, Self.delayMs)
        }
        let path = request.url?.path ?? ""
        let payload: [String: Any]
        if path.contains("/tool_router/session") && !path.contains("/toolkits") {
            payload = [
                "session_id": "trs_perf",
                "mcp": ["url": "https://backend.composio.dev/tool_router/trs_perf/mcp"],
                "config": ["user_id": "u1", "multi_account": ["enable": true]],
            ]
        } else if path.hasSuffix("/auth_configs") || path == "/api/v3/toolkits" {
            payload = ["items": [], "next_cursor": ""]
        } else {
            let cursor = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "cursor" })?.value ?? ""
            let pageIndex = Int(cursor) ?? 0
            let startIdx = pageIndex * 50
            let items = (0..<50).map { i -> [String: Any] in
                let idx = startIdx + i
                return [
                    "slug": "app_\(idx)",
                    "name": "App \(String(format: "%04d", 9999 - idx))",
                    "meta": ["logo": "", "description": "Fixture app \(idx)"],
                ]
            }
            let next = (pageIndex + 1 < pages) ? String(pageIndex + 1) : ""
            payload = ["items": items, "next_cursor": next]
        }
        let body = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data("{}".utf8)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        let finish = { [weak self] in
            guard let self else { return }
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: body)
            self.client?.urlProtocolDidFinishLoading(self)
        }
        if delay > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(delay), execute: finish)
        } else {
            _ = count
            finish()
        }
    }

    override func stopLoading() {}

    static func reset(totalPages: Int = 50, delayMs: Int = 0) {
        lock.withLock {
            self.requestCount = 0
            self.totalPages = totalPages
            self.delayMs = delayMs
        }
    }

    static var requests: Int { lock.withLock { requestCount } }
}

@Suite(.serialized) @MainActor struct ComposioMarketplaceSharePerfProofTests {
    // MARK: I-12 (IP-5 / CE-2, P0): ComposioPages cap & batched publish + ConnectAppsList progressive paint & fresh appear skip

    @Test func i12_composioPagesCapBatchedPublishAndConnectAppsListProgressive() async throws {
        // 1. ComposioPages.load(all: true) against 50 pages -> cap pages <=20 & batch @Observable items publishes <=5
        let keys = ComposioKeychain(service: "tests.composio.perf.\(UUID().uuidString)")
        defer { keys.clear() }
        try keys.save("ak_fixture_perf")
        ComposioPagesStub.reset(totalPages: 50)
        let client = ComposioClient(keys: keys, session: ComposioClient.makeSession(protocols: [ComposioPagesStub.self]), base: ComposioClient.productionBase)
        let pages = ComposioPages()
        @MainActor final class ItemObserver {
            var publishes = 0
            weak var target: ComposioPages?
            init(_ target: ComposioPages) { self.target = target }
            func watch() {
                guard let target else { return }
                withObservationTracking {
                    _ = target.items.count
                } onChange: { [weak self] in
                    Task { @MainActor in
                        self?.publishes += 1
                        self?.watch()
                    }
                }
            }
        }
        let observer = ItemObserver(pages)
        observer.watch()
        let req = ComposioPages.Request(session: "trs_perf", search: "", connected: false, revision: 1)
        await pages.load(req, client: client, all: true)
        try? await Task.sleep(for: .milliseconds(50))
        let fetchedPages = ComposioPagesStub.requests
        let itemPublishes = observer.publishes
        #expect(fetchedPages <= 20, "I-12 ComposioPages.load(all: true) must cap pages <=20 (fetched \(fetchedPages) sequential pages)")
        #expect(itemPublishes <= 6, "I-12 ComposioPages.load(all: true) must batch @Observable items publishes (got \(itemPublishes) publishes)")

        // 2. ConnectAppsList.loading must paint progressively when managed & presets are ready while Composio still loads
        let fakeGateway = BotsFakeGatewayClient()
        fakeGateway.on("connectors.list") { _ in ["available": true, "connectors": []] }
        fakeGateway.on("connectors.catalog") { _ in ["connectors": [["slug": "gmail", "name": "Gmail"]]] }
        fakeGateway.on("connectors.accounts") { _ in ["accounts": []] }
        fakeGateway.on("connectors.policy.get") { _ in ["layers": []] }
        fakeGateway.on("mcp.catalog") { _ in ["servers": []] }
        fakeGateway.on("mcp.servers.list") { _ in ["servers": []] }
        fakeGateway.on("mcp.servers.status") { _ in ["servers": []] }

        let capStore = CapabilitiesStore(client: fakeGateway)
        let services = CapabilitiesFakeServices(capStore)
        let list = ConnectAppsList(services: services, profile: "default")
        defer { list.capabilities.disappear() }
        await list.managed?.reload()
        // Wait for presets via refresh path or direct start while composio stays .loading
        #expect(list.composio.phase == .loading)
        #expect(list.managed?.phase == .ready)
        list.rebuild(list.input)
        let stillBlocked = list.loading
        #expect(!stillBlocked, "I-12 ConnectAppsList.loading must paint progressively once managed apps are ready instead of blocking on Composio (loading=\(stillBlocked))")

        // 3. ComposioModel.loadHome must fetch popular in parallel with connected (not sequentially after connected)
        ComposioPagesStub.reset(totalPages: 1, delayMs: 130)
        let parallelComposio = ComposioModel(services: services, keys: keys, client: client, browseFirst: true)
        parallelComposio.phase = .ready
        parallelComposio.session = ComposioSession(id: "trs_perf", mcpURL: "https://backend.composio.dev/mcp", userID: "u1", multiAccount: false)
        let loadStart = ContinuousClock.now
        await parallelComposio.loadHome()
        let loadDuration = loadStart.duration(to: .now)
        let loadMs = Int(loadDuration.components.seconds * 1000) + Int(loadDuration.components.attoseconds / 1_000_000_000_000_000)
        #expect(loadMs < 220,
                "I-13 ComposioModel.loadHome must fetch popular in parallel with connected (took \(loadMs)ms with 130ms RTT per call)")

        // 4. ConnectAppsList.appeared() must skip redundant composio.loadHome() when freshly loaded
        ComposioPagesStub.reset(totalPages: 1, delayMs: 0)
        let appearComposio = ComposioModel(services: services, keys: keys, client: client, browseFirst: true)
        let list2 = ConnectAppsList(services: services, profile: "default", composio: appearComposio)
        defer { list2.capabilities.disappear() }
        await list2.composio.start()
        await list2.refresh()
        #expect(list2.composio.phase == .ready && list2.composio.connected != nil)
        try? await Task.sleep(for: .milliseconds(100)) // allow detached loadSignInRules() to settle
        let reqsBeforeAppear = ComposioPagesStub.requests
        list2.appeared()
        try? await Task.sleep(for: .milliseconds(150))
        let reqsAfterAppear = ComposioPagesStub.requests
        #expect(reqsAfterAppear == reqsBeforeAppear,
                "I-12 ConnectAppsList.appeared() must skip redundant composio.loadHome() within 60s freshness window (before=\(reqsBeforeAppear), after=\(reqsAfterAppear))")
    }

    // MARK: I-34 (IP-15 + IP-18 + IP-19, P1): TelegramQR cache, Formatters, Marketplace cache & ShareSender appex cap

    @Test func i34_telegramQRCacheFormattersAndMarketplaceSpeed() async throws {
        // 1. TelegramQR.image must cache UIImage across repeated calls for the same payload (no fresh CIContext per body pass)
        let payload = "tg://resolve?domain=hermes_fixture_bot&start=tok_12345"
        let qr1 = try #require(TelegramQR.image(payload))
        let qr2 = try #require(TelegramQR.image(payload))
        #expect(qr1 === qr2, "I-34 TelegramQR.image must reuse cached UIImage for identical payload instead of recreating CIContext every SwiftUI body")

        // 2. ProactivityBeta.clockWords & ComposioCatalog.date correctness + performance sanity
        let us = Locale(identifier: "en_US_POSIX")
        #expect(ProactivityBeta.clockWords("08:00", locale: us) == "8:00 AM")
        #expect(ProactivityBeta.clockWords("22:30", locale: us) == "10:30 PM")
        #expect(ComposioCatalog.date("2026-09-29T20:00:00Z") != nil)
        #expect(ComposioCatalog.date("2026-09-29T20:00:00.123Z") != nil)

        // 3. ShareSender Hermes sessionAuthority path must enforce appex-safe 6 MB image byte limit
        #expect(ShareSender.sessionAuthorityImageLimit(requestLimit: ShareRules.defaultLimitBytes, inExtension: true) == 6 << 20,
                "I-34 ShareSender must cap sessionAuthority image base64 uploads to 6 MB inside the 120 MB appex")
        #expect(ShareSender.sessionAuthorityImageLimit(requestLimit: 4 << 20, inExtension: true) == 4 << 20,
                "I-34 ShareSender must honor smaller caller requestLimit inside appex")
        #expect(ShareSender.sessionAuthorityImageLimit(requestLimit: ShareRules.defaultLimitBytes, inExtension: false) == ShareRules.defaultLimitBytes,
                "I-34 ShareSender must preserve full requestLimit outside the share extension")

        // 4. MarketplaceState.snapshot must memoize filter+sort across repeated reads & "Show More" paging,
        //    recomputing only when query/filter/catalog revision actually changes.
        let entries: [PluginCatalogEntry] = (0..<120).map { i in
            PluginCatalogEntry(
                name: i % 3 == 0 ? "alpha-tool-\(i)" : "beta-tool-\(i)",
                description: "Synthetic plugin \(i) for marketplace memoization test.",
                repo: "https://github.com/example/plugin-\(i)",
                sha: "0123456789abcdef",
                subdir: "",
                tier: i % 5 == 0 ? "official" : "community",
                category: .tools,
                maintainer: "fixture",
                version: "1.0.0",
                requiresHermes: "",
                platforms: [],
                providesTools: [],
                requiresEnv: [],
                docsURL: nil,
                image: nil,
                stars: 120 - i,
                addedAt: nil,
                updatedAt: nil
            )
        }
        let mState = MarketplaceState(kind: .plugins)
        let snap1 = mState.snapshot(plugins: entries, skills: [], pluginsRevision: 1, skillsRevision: 1)
        let snap2 = mState.snapshot(plugins: entries, skills: [], pluginsRevision: 1, skillsRevision: 1)
        mState.limit += MarketplaceState.page
        let snap3 = mState.snapshot(plugins: entries, skills: [], pluginsRevision: 1, skillsRevision: 1)
        #expect(snap1.found.count == 120 && snap2.found.count == 120 && snap3.found.count == 120)
        #expect(mState.snapshotComputes == 1,
                "I-34 MarketplaceState.snapshot must memoize across repeated body reads and Show More paging (got \(mState.snapshotComputes) computes)")
        mState.query = "alpha"
        let snap4 = mState.snapshot(plugins: entries, skills: [], pluginsRevision: 1, skillsRevision: 1)
        #expect(snap4.found.count == 40)
        #expect(mState.snapshotComputes == 2,
                "I-34 MarketplaceState.snapshot must recompute once when query changes (got \(mState.snapshotComputes) computes)")
    }

    // MARK: I-36 (IP-20, P2): SVGLogo clipPath depth guard & LogoStores singleflight + negative cache

    @Test func i36_svgLogoClipDepthGuardAndLogoStoresSingleflight() async throws {
        // 1. SVGLogo.applyClip must enforce depth < 40 guard (same as draw) so deep/cyclic <clipPath><use> cannot stack-overflow
        // Build a non-crashing chain of 55 nested <use> inside <clipPath> leading to a rect covering the whole 24x24 canvas.
        // Without a depth < 40 guard (main), applyClip traverses all 55 levels and paints blue pixels.
        // With depth < 40 guard (fixed), applyClip stops before level 55 -> empty clip -> transparent canvas (alpha == 0).
        var defs = ""
        for i in 0..<55 {
            defs += "<g id=\"u\(i)\"><use href=\"#u\(i + 1)\"/></g>"
        }
        defs += "<rect id=\"u55\" x=\"0\" y=\"0\" width=\"24\" height=\"24\"/>"
        let deepClipSVG = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
          <defs>\(defs)<clipPath id="cp"><use href="#u0"/></clipPath></defs>
          <rect x="0" y="0" width="24" height="24" fill="#0066ff" clip-path="url(#cp)"/>
        </svg>
        """
        let rendered = await SVGLogo.decode(Data(deepClipSVG.utf8))
        var alpha: UInt8 = 0
        if let cg = rendered?.cgImage {
            var pixel: [UInt8] = [0, 0, 0, 0]
            let ctx = CGContext(
                data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            )!
            ctx.draw(cg, in: CGRect(x: -cg.width / 2, y: -cg.height / 2, width: cg.width, height: cg.height))
            alpha = pixel[3]
        }
        #expect(alpha == 0,
                "I-36 SVGLogo.applyClip must stop at depth < 40 (depth-55 chain rendered alpha=\(alpha), proving unbounded recursion)")

        // 2. ComposioLogoStore & ManagedLogoStore: 8 concurrent requests must coalesce to 1 HTTP hit + 404 negative cache
        let server = try await LoopbackLogoServer()
        defer { server.stop() }

        setenv("HQN_COMPOSIO_BASE", server.baseURL.absoluteString, 1)
        defer { unsetenv("HQN_COMPOSIO_BASE") }

        let slugOK = "perfok\(UUID().uuidString.prefix(6))"
        let slugMissing = "perfmissing\(UUID().uuidString.prefix(6))"
        await withChildTasks(of: UIImage?.self) { group in
            for _ in 0..<8 {
                group.addTask { await ComposioLogoStore.shared.image(slug: slugOK, logo: "") }
            }
            while let img = await group.next() { #expect(img != nil) }
        }
        let composioHits = server.hits(for: slugOK)
        #expect(composioHits == 1, "I-36 ComposioLogoStore must singleflight 8 concurrent fetches to 1 HTTP hit (got \(composioHits))")

        _ = await ComposioLogoStore.shared.image(slug: slugMissing, logo: "")
        _ = await ComposioLogoStore.shared.image(slug: slugMissing, logo: "")
        let composio404Hits = server.hits(for: slugMissing)
        #expect(composio404Hits == 1, "I-36 ComposioLogoStore must negative-cache 404s (got \(composio404Hits) hits for 2 calls)")

        let managedURL = server.baseURL.appendingPathComponent("managed-\(slugOK).svg").absoluteString
        let managedMissingURL = server.baseURL.appendingPathComponent("managed-\(slugMissing).svg").absoluteString
        await withChildTasks(of: UIImage?.self) { group in
            for _ in 0..<8 {
                group.addTask { await ManagedLogoStore.shared.image(managedURL) }
            }
            while let img = await group.next() { #expect(img != nil) }
        }
        let managedHits = server.hits(for: "managed-\(slugOK)")
        #expect(managedHits == 1, "I-36 ManagedLogoStore must singleflight 8 concurrent fetches to 1 HTTP hit (got \(managedHits))")

        _ = await ManagedLogoStore.shared.image(managedMissingURL)
        _ = await ManagedLogoStore.shared.image(managedMissingURL)
        let managed404Hits = server.hits(for: "managed-\(slugMissing)")
        #expect(managed404Hits == 1, "I-36 ManagedLogoStore must negative-cache 404s (got \(managed404Hits) hits for 2 calls)")
    }
}
