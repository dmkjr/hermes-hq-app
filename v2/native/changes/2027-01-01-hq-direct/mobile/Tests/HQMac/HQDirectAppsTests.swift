import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Direct app sign-in", .serialized) struct DirectApps {
        @Test(arguments: [false, true]) func proofBeforeChangingAccess(_ allow: Bool) async throws {
            let method = "hq.direct.change"
            let mac = try await TalkingMac(extra: Apps.methods + [method, "hq.direct.status"])
            mac.on(method) { fields in
                .ok(["agentId": fields["agentId"] ?? .null, "approved": .bool(fields["confirm"]?.bool == true)])
            }
            let client = mac.client()
            defer { client.shutdown(); mac.stop() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let unlock = HQMacUnlock(check: { _ in allow ? .passed : .refused }, center: NotificationCenter())
            let apps = try #require(HQMacApps(client, unlock: unlock))
            do {
                let result = try await apps.changeDirect([
                    "agentId": "otto", "mode": "connect", "slug": "notion", "revision": "off-1",
                ])
                #expect(allow && result["approved"]?.bool == true && result["agentId"]?.string == "otto")
            } catch {
                #expect(!allow && HQMacApps.isStopped(error))
            }
            #expect(mac.seen(method).count == (allow ? 1 : 0))
        }
    }
}
