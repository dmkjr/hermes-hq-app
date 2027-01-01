import Testing
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("Supervised steps on your Mac") struct Supervised {
        @Test func aSharedControlIsAlwaysOneStep() throws {
            let row = TalkingMac.request("browser-1", [
                "supervised": true, "title": "Type in the highlighted field", "cwd": "", "command": "Type in the highlighted field",
                "description": "https://shop.example.com\nc12345678-2 search\n\"blue shoes\"", "notes": []
            ])
            let request = try #require(HQMacApproval(row, epoch: 2))
            #expect(request.choices == [.once] && request.offers(.deny))
            #expect(request.reviewNotes == hqText("Use your Mac for sign-in, file selection and window changes. Stop the reply here to end control."))
            #expect(request.reason.hasSuffix("\"blue shoes\""))
        }

        @Test func aWindowActionWithoutARevisionCannotBeApproved() throws {
            let row = TalkingMac.request("window-1", revision: nil, ["supervised": true, "title": "Bring an app to the front"])
            let request = try #require(HQMacApproval(row, epoch: 3))
            #expect(!request.offers(.once) && !request.offers(.chat))
            let ordinary = try #require(HQMacApproval(TalkingMac.request(), epoch: 3))
            #expect(ordinary.choices == [.once, .chat] && ordinary.reviewNotes == ordinary.notes.first?.words)
        }
    }
}
