import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Import a Hermes profile", .serialized) struct HermesImport {
        @Test func aReviewedProfileNeverCarriesExistingDraftPermissionsOrInstructions() async throws {
            let mac = try await TalkingMac(extra: Bots.calls + HQMacHermesImport.methods)
            defer { mac.stop() }
            mac.on("models.list") { _ in .ok(["models": [["provider": "demo", "id": "writer"]]]) }
            mac.on("hq.hermes.choose") { _ in .ok(["profiles": [["name": "Willow", "ticket": "example", "main": false]]]) }
            mac.on("hq.hermes.review") { _ in .ok(["ticket": "example", "revision": "stamp", "history": false,
                "instructions": 34, "notes": 18, "skills": ["proofread"], "schedules": [], "warnings": [], "chats": 0, "messages": 0]) }
            mac.on("hq.hermes.create") { _ in .ok(["ok": true, "agentId": "willow"]) }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let editor = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: nil)
            await editor.load()
            editor.name = "Willow"
            editor.instructions = "Unrelated draft."
            editor.access = .full
            let outline = try #require(HQMacBotOutline("Plan my garden."))
            #expect(editor.canUseOutline)
            await editor.hermes.choose(editor)
            #expect(!editor.useOutline(outline))
            #expect(editor.name == "Willow" && editor.instructions == "Unrelated draft.")
            #expect(mac.seen("hq.hermes.review") == [["ticket": "example", "history": false]])
            try #require(editor.hermes.ready && editor.canSave)
            editor.hermes.items[1].included = false
            #expect(await editor.save() == "willow")
            #expect(mac.seen("hq.hermes.create") == [["ticket": "example", "revision": "stamp", "history": false, "name": "Willow",
                "model": "demo/writer", "instructions": true, "notes": false, "skills": true, "schedules": false]])
            #expect(mac.seen("hq.phone.full").isEmpty && mac.seen("agents.create").isEmpty && mac.seen("chat.send").isEmpty)
        }
    }
}
