import Foundation
import Synchronization
import Testing
@testable import HermesHQNative

private nonisolated final class NoopPluginSockets: GatewayPluginSockets, Sendable {
    func pluginSocket(path: String, query: [URLQueryItem]) async throws -> URLSessionWebSocketTask {
        throw HTTPError(status: 503, body: nil)
    }
}

@MainActor
@Suite(.serialized)
struct RemoteMediaAndBrowserPerfTests {

    // MARK: I-28 (MH-9, P1): Bounded DNS queue in RemoteImagePolicy + remote AsyncLimiter in MediaLoader

    @Test func remoteImagePolicyCapsConcurrentDNSLookups() async {
        let state = Mutex<(active: Int, peak: Int)>((0, 0))
        let resolver: @Sendable (String) -> [String] = { _ in
            state.withLock { s in
                s.active += 1
                if s.active > s.peak { s.peak = s.active }
            }
            Thread.sleep(forTimeInterval: 0.08)
            state.withLock { $0.active -= 1 }
            return ["93.184.216.34"]
        }

        await withChildTasks(of: Bool?.self) { group in
            for i in 0..<16 {
                let url = URL(string: "https://host-\(i).example.com/pic.png")!
                group.addTask {
                    await RemoteImagePolicy.admission(url, timeout: .seconds(5), resolver: resolver)
                }
            }
            var ok = 0
            while let result = await group.next() {
                if result == true { ok += 1 }
            }
            #expect(ok == 16)
        }

        let peak = state.withLock { $0.peak }
        #expect(peak <= 4, "RemoteImagePolicy spawned \(peak) concurrent blocking DNS lookups (expected <= 4)")
    }

    @Test func mediaLoaderBoundsRemoteDownloadsWithLimiter() {
        var hasRemoteLimiter = false
        for child in Mirror(reflecting: MediaLoader.shared).children {
            if let label = child.label, label.localizedCaseInsensitiveContains("remote"),
               child.value is AsyncLimiter {
                hasRemoteLimiter = true
            }
        }
        #expect(hasRemoteLimiter, "MediaLoader lacks an AsyncLimiter for .remote media downloads")
    }

    // MARK: I-36 (Browser part, P2): BrowserService.plugin() singleflight

    @Test func browserServicePluginCoalescesConcurrentRequests() async throws {
        let client = BotsFakeGatewayClient()
        let healthPayload: JSONValue = ["installed": true, "protocol": 3, "features": ["control": true, "watch": true]]
        client.onREST { _, path, _, _ in
            guard path.hasSuffix("/health") else { throw HTTPError(status: 404, body: nil) }
            try await Task.sleep(for: .milliseconds(80))
            return try healthPayload.encoded()
        }

        let service = BrowserService(rest: client, sockets: NoopPluginSockets())
        async let p1 = service.plugin()
        async let p2 = service.plugin()
        async let p3 = service.plugin()
        async let p4 = service.plugin()
        async let p5 = service.plugin()
        async let p6 = service.plugin()
        let results = try await [p1, p2, p3, p4, p5, p6]
        #expect(results.count == 6)

        let healthCalls = client.restCalls.filter { $0.path.hasSuffix("/health") }.count
        #expect(healthCalls == 1, "BrowserService.plugin() fired \(healthCalls) concurrent /health RPCs instead of singleflight 1")
    }
}
