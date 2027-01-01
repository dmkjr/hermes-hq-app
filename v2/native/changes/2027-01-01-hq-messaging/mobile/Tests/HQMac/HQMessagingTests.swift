import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Standalone messaging", .serialized) struct Messaging {
        @Test func connectorSearchKeepsDirectAppsServersAndMessagingTogether() {
            let id = ConnectAppsScreens.directoryID
            let title = HQMacConnectors.title
            let keywords = HQMacConnectors.keywords
            for item in [MoreSearch.Item(id: id, title: title, keywords: keywords),
                         MoreSearch.Item(id: "tab-page-\(id)", title: title, keywords: keywords, tabPageID: id)] {
                for query in ["Notion", "Linear", "MCP servers", "Messaging", "Slack", "Telegram", "Discord", "WhatsApp"] {
                    let matches = MoreSearch.results(query: query, pages: [item], bots: [], sessions: [], settings: [], actions: [])
                    #expect(matches.flatMap(\.rows).map(\.id) == [item.id], "Missing Connectors result for \(query)")
                }
            }
        }

        @Test func readOnlyConnectorsDoNotRequestAnUnlockOrSendAChange() async throws {
            let methods = ["hq.direct.change", "hq.mcp.change", "hq.channels.change"]
            let mac = try await TalkingMac(extra: Apps.methods + methods)
            let client = mac.client()
            defer { client.shutdown(); mac.stop() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let unlock = HQMacUnlock(check: { _ in
                Issue.record("A read-only connector requested approval")
                return .refused
            }, center: NotificationCenter())
            let apps = try #require(HQMacApps(client, unlock: unlock))
            client.desk.setMacReadOnly(true)
            await #expect(throws: HQMacProblem.self) { try await apps.changeDirect(["agentId": "otto", "mode": "connect"]) }
            await #expect(throws: HQMacProblem.self) { try await apps.changeMcp(["op": "access", "on": true]) }
            await #expect(throws: HQMacProblem.self) { try await apps.changeMessaging(["action": "enable"]) }
            for method in methods { #expect(mac.seen(method).isEmpty) }
        }

        @Test func searchAndLocalConfirmation() async throws {
            #expect(HQMessagingService.matching("  DISCORD ") == [.discord])
            #expect(HQMessagingService.matching("messaging").count == 4)
            #expect(HQMessagingService.matching("Notion").isEmpty)
            let change = "hq.channels.change"
            let mac = try await TalkingMac(extra: Apps.methods + ["hq.channels.list", change])
            mac.on("hq.channels.list") { _ in .ok(["revision": "one", "routes": [], "bots": [["id": "otto", "name": "Otto", "eligible": true]]]) }
            mac.on(change) { p in
                guard p["confirm"]?.bool == true, p["agentId"]?.string == "otto", p["revision"]?.string == "one",
                      p["senders"]?.string == "42" else { return .no("INVALID_REQUEST", "Check settings.") }
                return .ok(["revision": "two"])
            }
            let client = mac.client()
            defer { client.shutdown(); mac.stop() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let denied = HQMacUnlock(check: { _ in .refused }, center: NotificationCenter())
            let first = try #require(HQMacApps(client, unlock: denied))
            let initial = try await first.mac.call("hq.channels.list")
            #expect(initial["revision"]?.string == "one")
            let params: [String: JSONValue] = ["agentId": "otto", "action": "enable", "provider": "telegram",
                                               "revision": "one", "senders": "42", "room": ""]
            do {
                _ = try await first.changeMessaging(params)
                Issue.record("Cancelled confirmation went through")
            } catch { #expect(HQMacApps.isStopped(error)) }
            #expect(mac.seen(change).isEmpty)
            let accepted = HQMacUnlock(check: { _ in .passed }, center: NotificationCenter())
            let second = try #require(HQMacApps(client, unlock: accepted))
            let saved = try await second.changeMessaging(params)
            #expect(saved["revision"]?.string == "two")
            #expect(mac.seen(change).count == 1)
            #expect(mac.seen("hq.apps.setup").isEmpty)
        }
    }
}
