import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Check-ins and learning", .serialized) struct Assistance {
        private nonisolated static let data: JSONValue = [
            "agentId": "otto", "revision": "r1", "checkIns": true, "learning": "review",
            "daily": 3, "quietStart": 21, "quietEnd": 8,
            "pending": [["id": "w", "title": "garden.txt", "due": 1800000000000, "watching": true]],
            "suggestions": [["id": "s", "name": "review-files", "description": "Review files.", "instructions": "Read and compare."]]
        ]

        @Test func aPhoneReviewsTheSameRecipeAndSendsOnlyItsId() async throws {
            let mac = try await TalkingMac(extra: ["hq.assistance.get", "hq.assistance.change"])
            defer { mac.stop() }
            mac.on("hq.assistance.get") { _ in .ok(Self.data) }
            mac.on("hq.assistance.change") { _ in .ok(Self.data) }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let model = HQMacAssistanceModel(mac: try #require(HQMacBots(client)), bot: "otto")
            await model.load()
            let info = try #require(model.value)
            #expect(info.pending.first?.watching == true && info.suggestions.first?.steps == "Read and compare.")
            #expect(HQMacAssistance(Self.data, bot: "wren") == nil)
            await model.change("save", "s")
            await model.change("cancel", "w")
            let edits = mac.seen("hq.assistance.change")
            #expect(edits.first?.object == ["agentId": "otto", "revision": "r1", "field": "save", "value": "s"])
            #expect(edits.last?.object == ["agentId": "otto", "revision": "r1", "field": "cancel", "value": "w"])
        }
    }
}
