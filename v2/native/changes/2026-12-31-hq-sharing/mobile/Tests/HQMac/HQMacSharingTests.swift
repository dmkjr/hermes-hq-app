import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Review the model before sharing", .serialized) struct Sharing {
        @Test func aProviderChangeNamesTheNewChoiceWithoutSending() async throws {
            let mac = try await TalkingMac(extra: Bots.calls)
            defer { mac.stop() }
            mac.on("models.list") { _ in .ok(["models": [["provider": "demo", "id": "one"], ["provider": "custom-abcd1234", "id": "two"]]]) }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let editor = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: nil)
            await editor.load()
            editor.name = "June"
            editor.model = "demo/one"
            #expect(editor.sharingChoice == "demo/one")
            editor.model = "custom-abcd1234/two"
            #expect(editor.sharingChoice == "custom-abcd1234/two")
            editor.model = ""
            #expect(editor.sharingChoice == nil)
            #expect(mac.seen("agents.create").isEmpty && mac.seen("chat.send").isEmpty)
        }
    }
}
