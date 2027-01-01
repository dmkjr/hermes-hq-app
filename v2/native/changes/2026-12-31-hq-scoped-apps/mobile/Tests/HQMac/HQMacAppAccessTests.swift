import Testing
@testable import HermesHQNative

@MainActor @Suite("Connected account choices") struct HQMacAppAccessTests {
    @Test func bindsChoicesToAccountAndBot() throws {
        let row: JSONValue = [
            "revision": "d-1", "app": ["noAuth": false],
            "accounts": [
                ["id": "one", "status": "ACTIVE", "alias": "Home"],
                ["id": "two", "status": "ACTIVE", "alias": "Work"],
                ["id": "expired", "status": "EXPIRED", "alias": "Old"],
            ],
            "permissions": [
                ["agentId": "otto", "all": false, "accounts": [["id": "two", "mode": "ask"], ["id": "one", "mode": "read"]]],
                ["agentId": "wren", "all": true, "accounts": []],
                ["agentId": "rook", "all": false, "accounts": [["id": "one", "mode": "unknown"]]],
            ],
        ]
        let page = try #require(HQAccountChoices(row, revision: "s-1"))
        #expect(page.revision == "s-1")
        #expect(page.before == "d-1")
        #expect(page.options.map(\.label) == ["Home", "Work"])
        #expect(page.options[0].modes == ["otto": "read", "wren": "all"])
        #expect(page.options[1].modes == ["otto": "ask", "wren": "all"])
    }

    @Test func macAppsCanBeAvailableBeforeProjectSetup() throws {
        let status = try #require(HQMacAppsStatus(["configured": false, "revision": "s-1", "macRevision": "m-1"]))
        #expect(status.macApps)
        #expect(status.macRevision == "m-1")
        let legacy = try #require(HQMacAppsStatus(["configured": true, "revision": "s-2"]))
        #expect(!legacy.macApps)
        #expect(HQAccountChoices(["revision": "d-1"], revision: "s-2") == nil)
    }
}
