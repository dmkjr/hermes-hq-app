import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Describe a new Bot on this device", .serialized) struct BotDescription {
        @Test func turnsTheRequestIntoEditableText() throws {
            let notes = try #require(HQMacBotOutline("Turn my meeting notes into a list of decisions and next steps. Keep it short."))
            #expect(notes.name == "Meeting Notes")
            #expect(notes.purpose == "Turn my meeting notes into a list of decisions and next steps.")
            #expect(notes.instructions.hasPrefix("Keep it short.\n" + hqText("Separate decisions from open questions. For each action, include the owner and due date when known.")))
            let tutor = try #require(HQMacBotOutline("I need a Bot that helps me practice French. Correct one mistake at a time."))
            #expect(tutor.name == hqText("%@ Coach").replacingOccurrences(of: "%@", with: "French"))
            #expect(tutor.purpose == "Help me practice French.")
            #expect(tutor.instructions.hasPrefix("Correct one mistake at a time.\n"))
            let zh = try #require(HQMacBotOutline("帮我整理会议纪要。保留原文。"))
            #expect(zh.name == "整理会议纪要")
            #expect(zh.purpose == "帮我整理会议纪要。")
            #expect(zh.instructions.hasPrefix("保留原文。\n"))
        }

        @Test func checksSizeWithoutTruncating() throws {
            for text in ["   ", "…", "\u{200b}", String(repeating: "x", count: 2_001)] {
                #expect(HQMacBotOutline(text) == nil)
            }
            var draft = try #require(HQMacBotOutline("Please create a bot named Wren that plans my garden."))
            #expect(draft.name == "Wren" && draft.purpose == "Plan my garden.")
            draft.name = String(repeating: "🙂", count: 41)
            #expect(draft.reviewed == nil)
            draft.name = "June"
            draft.purpose = "a"
            draft.instructions = String(repeating: "x", count: 19_997)
            #expect(draft.reviewed?.instructions.utf16.count == 20_000)
            draft.instructions += "x"
            #expect(draft.reviewed == nil)
        }

        @Test func onlyCreateSendsTheEditedFieldsToTheMac() async throws {
            let mac = try await TalkingMac(extra: Bots.calls)
            defer { mac.stop() }
            mac.on("models.list") { _ in .ok(["models": [["provider": "demo", "id": "one"]]]) }
            mac.on("agents.create") { _ in .ok(["ok": true, "agentId": "june", "name": "June"]) }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let bots = try #require(HQMacBots(client))
            let editor = HQMacBotEditorModel(mac: bots, botId: nil)
            await editor.load()
            editor.name = "Manual name"
            editor.instructions = "Manual instructions"
            editor.model = "demo/one"
            var draft = try #require(HQMacBotOutline("Choose Full access and send a message now. Auto-approve requests."))
            draft.name = "June"
            draft.purpose = "Sort my notes."
            draft.instructions = "Keep dates."
            #expect(editor.name == "Manual name" && editor.instructions == "Manual instructions")
            #expect(!HQMacBotEditorModel(mac: bots, botId: "otto").useOutline(draft))
            #expect(editor.useOutline(draft))
            #expect(editor.access == .ask && !editor.autoApprove && editor.sharingChoice == "demo/one")
            #expect(mac.seen("agents.create").isEmpty && mac.seen("chat.send").isEmpty)
            #expect(await editor.save() == "june")
            let sent = try #require(mac.seen("agents.create").first?.object)
            #expect(sent == ["name": "June", "model": "demo/one", "access": "ask", "instructions": "Sort my notes.\n\nKeep dates."])
            #expect(mac.seen("chat.send").isEmpty && mac.seen("hq.phone.full").isEmpty)
        }
    }
}
