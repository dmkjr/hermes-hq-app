import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("MCP servers on a paired Mac", .serialized) struct McpServers {
        @Test func summaryIsScopedAndRequiresCompleteGrants() throws {
            let value = try #require(HQMcpList([
                "revision": "1",
                "servers": [["id": "one", "name": "Garden", "transport": "stdio", "managed": false, "bots": ["otto"]]],
                "bots": [["id": "otto", "name": "Otto", "automatic": false, "barred": true]],
            ]))
            #expect(value.servers.first?.local == true)
            #expect(value.servers.first?.bots == ["otto"])
            #expect(value.bots.first?.barred == true)
            #expect(HQMcpList(["revision": "2", "servers": [], "bots": [["id": "wren"]]]) == nil)
            #expect(HQMacConnectors.keywords.contains("MCP servers"))
        }

        @Test(arguments: [true, false]) func changesNeedFreshProof(_ pass: Bool) async throws {
            let mac = try await TalkingMac(extra: Apps.methods + ["hq.mcp.list", "hq.mcp.change"])
            mac.on("hq.mcp.change") { p in
                guard p["confirm"]?.bool == true, p["revision"]?.string == "1" else {
                    return .no("CONFIRM_REQUIRED", "Check again")
                }
                return .ok(["revision": "2", "servers": [], "bots": []])
            }
            let client = mac.client()
            defer { client.shutdown(); mac.stop() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let unlock = HQMacUnlock(check: { _ in pass ? .passed : .refused }, center: NotificationCenter())
            let apps = try #require(HQMacApps(client, unlock: unlock))
            #expect(apps.mac.offers("hq.mcp.list"))
            do {
                let reply = try await apps.changeMcp(["op": "access", "id": "one", "revision": "1", "agentId": "otto", "on": true])
                #expect(pass && HQMcpList(reply)?.revision == "2")
            } catch {
                #expect(!pass && HQMacApps.isStopped(error))
            }
            #expect(mac.seen("hq.mcp.change").count == (pass ? 1 : 0))
        }
    }
}
