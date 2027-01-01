import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Fallback models on the paired Mac", .serialized) struct Fallbacks {
    private let response: JSONValue = [
        "botName": "Otto", "primary": "orchard/apple", "revision": "seen", "supported": true, "requireLocal": false,
        "localOnly": false, "stale": false, "order": ["orchard/plum"],
        "models": [
            ["id": "orchard/pear", "recipient": "Orchard", "stamp": "pear-at-home", "local": true],
            ["id": "orchard/plum", "recipient": "Plum", "stamp": "plum-at-work", "local": false],
        ],
    ]

    @Test func localAndUnavailableModels() throws {
        let settings = try #require(HQMacFallbacks(response))
        #expect(settings.selection(["orchard/plum"], local: true) == nil)
        #expect(settings.selection(["orchard/pear", "orchard/pear"], local: false) == nil)
        #expect(settings.selection(["orchard/apple"], local: false) == nil)
        #expect(settings.selection(["orchard/pear"], local: true)?.first?.stamp == "pear-at-home")
        #expect(settings.selection([], local: false)?.isEmpty == true)
    }

    @Test func proofCoversOnlyTheReviewedOrderAndBot() async throws {
        let server = try await TalkingMac(extra: ["hq.fallbacks.get", "hq.fallbacks.save"])
        defer { server.stop() }
        let response = self.response
        server.on("hq.fallbacks.get") { _ in .ok(response) }
        server.on("hq.fallbacks.save") { _ in .ok(["saved": true]) }
        let client = server.client()
        defer { client.shutdown() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let mac = try #require(HQMacBots(client))
        let settings = try await mac.fallbackSettings("otto")
        #expect(settings.order == ["orchard/plum"])
        let unlock = HQMacUnlock(check: { _ in .passed }, center: NotificationCenter())
        let action = HQMacFullProof.Action.fallbacks("otto", "seen", false, ["pear-at-home", "plum-at-work"])
        guard case .allowed(let proof) = await unlock.proveFull([action]) else {
            Issue.record("Missing fixture proof")
            return
        }
        let order = ["orchard/pear", "orchard/plum"]
        await #expect(throws: HQMacProblem.self) {
            try await mac.saveFallbacks("wren", settings: settings, order: order, local: false, proof: proof)
        }
        await #expect(throws: HQMacProblem.self) {
            try await mac.saveFallbacks("otto", settings: settings, order: Array(order.reversed()), local: false, proof: proof)
        }
        #expect(server.seen("hq.fallbacks.save").isEmpty)
        try await mac.saveFallbacks("otto", settings: settings, order: order, local: false, proof: proof)
        #expect(server.seen("hq.fallbacks.save") == [[
            "agentId": "otto", "confirm": true, "revision": "seen", "localOnly": false,
            "choices": [["id": "orchard/pear", "stamp": "pear-at-home"], ["id": "orchard/plum", "stamp": "plum-at-work"]],
        ]])
    }
} }
