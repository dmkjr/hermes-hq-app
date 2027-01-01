import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @Suite("Workflows in Jobs", .serialized) @MainActor struct Workflows {
        @Test func pairsOnlyWithAMacThatOffersWorkflows() async throws {
            let mac = try await TalkingMac(extra: ["hq.workflows.list", "hq.workflows.get", "hq.workflows.change"])
            defer { mac.stop() }
            mac.on("hq.workflows.list") { _ in .ok(["bots": [["id": "ivy", "name": "Ivy", "locked": false]], "items": []]) }
            mac.on("hq.workflows.change") { _ in .ok(["id": "fruit"]) }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let jobs = JobsStore(client: client, account: client.account, directory: nil)
            let bots = try #require(jobs.workflowMac)
            let index = try await bots.workflowList()
            #expect(index.bots.first?.name == "Ivy")
            var edit = HQWorkflows.Edit(owner: "ivy", draft: .init(name: "Fruit", trigger: "slack", steps: [
                .init(botId: "ivy", prompt: "Summarize"), .init(botId: "otto", prompt: "Check", contains: "apple", approval: true, notion: true)
            ], delivery: "reply"))
            _ = try await bots.changeWorkflow(edit.params(secret: "unused"))
            let sent = try #require(mac.seen("hq.workflows.change").first?.object)
            #expect(sent["secret"] == nil && sent["agentId"]?.string == "ivy")
            #expect(sent["definition"]?["steps"]?.array?.last?["approval"]?.bool == true)
            #expect(sent["definition"]?["steps"]?.array?.last?["notion"]?.bool == true)
            #expect(mac.seen("chat.send").isEmpty)
            edit.draft.trigger = "webhook"
            #expect(try edit.params(secret: "fixture")["secret"]?.string == "fixture")
        }

        @Test func anOlderMacKeepsJobsAlone() async throws {
            let mac = try await TalkingMac(extra: ["cron.list"])
            defer { mac.stop() }
            let client = mac.client()
            defer { client.shutdown() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let jobs = JobsStore(client: client, account: client.account, directory: nil)
            #expect(jobs.workflowMac == nil)
            #expect(mac.seen("hq.workflows.list").isEmpty)
        }
    }
}
