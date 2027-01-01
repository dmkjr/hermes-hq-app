import Foundation

extension JobsStore {
    var workflowMac: HQMacBots? {
        guard let mac = HQMacBots(client), mac.offers("hq.workflows.list"), mac.offers("hq.workflows.get") else { return nil }
        return mac
    }
}

/// Wire values only. Drafts, tokens and pending decisions stay in the presenting view.
nonisolated enum HQWorkflows {
    struct Bot: Decodable, Identifiable, Sendable {
        var id: String
        var name: String
        var locked: Bool
    }
    struct Step: Codable, Sendable {
        var botId: String
        var prompt = ""
        var contains = ""
        var approval = false
        var notion: Bool? = nil
    }
    struct Draft: Codable, Sendable {
        var name = ""
        var trigger = "manual"
        var cron = "0 9 * * 1-5"
        var channel = ""
        var sender = ""
        var steps: [Step]
        var delivery = "chat"
        var message: Bool { ["slack", "telegram", "whatsapp", "discord"].contains(trigger) }
        var external: Bool { message || trigger == "webhook" }
    }
    struct Item: Decodable, Sendable, Identifiable {
        var id: String
        var agentId: String
        var revision: Int
        var enabled: Bool
        var name: String
        var next: Double?
        var waiting: Int
        var busy: Bool
        var locked: Bool
        var status: String?

        var params: [String: JSONValue] { ["id": .string(id), "agentId": .string(agentId), "revision": .number(Double(revision))] }
    }
    struct Index: Decodable, Sendable {
        var bots: [Bot]
        var items: [Item]
    }
    struct Receipt: Decodable, Sendable {
        var step: Int
        var state: String
        var text: String
    }
    struct Route: Decodable, Sendable {
        var platform: String
        var accountId: String?
        var channel: String
        var thread: String?
        var sender: String
    }
    struct Summary: Decodable, Identifiable, Sendable {
        var id: String
        var status: String
        var started: Double
    }
    struct Run: Decodable, Identifiable, Sendable {
        var id: String
        var version: Int
        var status: String
        var step: Int
        var definition: Draft
        var route: Route?
        var input: String
        var history: [Receipt]
        var workingChat: String?
        var waitingFor: String?
        var resultChat: String?
    }
    struct Detail: Decodable, Sendable {
        var item: Item
        var definition: Draft
        var runs: [Summary]
        var run: Run?
        var retryable: Bool?
        var webhook: String?
        var listening: Bool?
    }
    struct Edit: Identifiable, Sendable {
        var id = UUID()
        var existing: Item?
        var owner: String
        var draft: Draft

        func params(secret: String) throws -> [String: JSONValue] {
            var params = existing?.params ?? ["agentId": .string(owner)]
            params["op"] = "save"
            params["definition"] = try JSONValue.parseFast(JSONEncoder().encode(draft))
            if draft.trigger == "webhook", !secret.isEmpty { params["secret"] = .string(secret) }
            return params
        }
    }

    static func request(_ op: String, item: Item, run: Run? = nil) -> [String: JSONValue] {
        var params = item.params
        params["op"] = .string(op)
        if let run {
            params["runId"] = .string(run.id)
            params["version"] = .number(Double(run.version))
        }
        return params
    }
}

extension HQMacBots {
    func workflowList() async throws -> HQWorkflows.Index {
        let answer = try await ask("hq.workflows.list", [:])
        return try JSONDecoder().decode(HQWorkflows.Index.self, from: answer.encoded())
    }

    func workflow(_ item: HQWorkflows.Item, run: String?) async throws -> HQWorkflows.Detail {
        var params: [String: JSONValue] = ["agentId": .string(item.agentId), "id": .string(item.id)]
        if let run { params["runId"] = .string(run) }
        let answer = try await ask("hq.workflows.get", params)
        let data = try JSONDecoder().decode(HQWorkflows.Detail.self, from: answer.encoded())
        guard data.item.id == item.id, data.item.agentId == item.agentId, run == nil || data.run?.id == run else { throw unread }
        return data
    }

    func changeWorkflow(_ params: [String: JSONValue]) async throws -> (id: String, run: String?) {
        guard changes("hq.workflows.change") else { throw HQMacProblem(words: hqText("Read only")) }
        let answer = try await ask("hq.workflows.change", params)
        guard let id = answer["id"]?.nonEmptyString, params["id"] == nil || params["id"]?.string == id else { throw unread }
        return (id, answer["runId"]?.string)
    }
}
