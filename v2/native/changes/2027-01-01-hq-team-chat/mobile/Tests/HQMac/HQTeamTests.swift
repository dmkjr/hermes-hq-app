import Testing
@testable import HermesHQNative

@Suite("HQ team chats") struct HQTeamTests {
    @Test func personalConversationsOnly() {
        #expect(HQChatTeam.supports("agent:otto:main"))
        #expect(HQChatTeam.supports("agent:otto:hq-side"))
        #expect(!HQChatTeam.supports("agent:otto:channel:slack"))
        #expect(!HQChatTeam.supports("agent:otto:cron:daily:1"))
        #expect(!HQChatTeam.supports(""))
    }

    @Test func reportsAndDrafts() throws {
        let team = try #require(HQChatTeam([
            "lead": "otto", "revision": "v1", "editable": true, "members": ["ivy", "wren"],
            "bots": [["id": "ivy", "name": "Ivy", "available": true], ["id": "wren", "name": "Wren", "available": false]],
            "tasks": [["id": "t", "goal": "Check", "bot": "ivy", "name": "Ivy", "status": "working"]]
        ]))
        #expect(team.recipients.map(\.handle) == ["@ivy"])
        #expect(team.tasks.first?.live == true)
        #expect(team.change("wren", on: false)["members"]?.array?.compactMap(\.string) == ["ivy"])
        #expect(team.change("ivy", on: false)["revision"]?.string == "v1")
        #expect(HQChatTeam.draft("@team", goal: nil, current: "Hello") == "@team Hello")
        #expect(HQChatTeam.draft("@ivy", goal: "Check", current: "Keep my draft") == nil)
        #expect(HQChatTeam.draft("@ivy", goal: "Check", current: "") == "@ivy Check")
    }
}
