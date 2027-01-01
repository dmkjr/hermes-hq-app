// What Bots on the person's own Mac used, as that Mac counted it. A provider that reports nothing is not guessed.

import Foundation

nonisolated struct HQMacUsage: Equatable, Sendable {
    struct Row: Equatable, Sendable, Identifiable {
        var id: String
        var name: String
        var tokens: Int
        var messages: Int
    }

    static let periods = [7, 30, 90]

    var days: Int
    /// The Mac's own days, oldest first, each one there.
    var daily: UsageReport
    var models: [Row]
    var bots: [Row]
    var tokens: Int
    var messages: Int
    var chats: Int
    var isEmpty: Bool { messages == 0 && tokens == 0 }

    init?(_ json: JSONValue, asked: Int) {
        guard let total = json["total"], total.object != nil, let days = json["daily"]?.array else { return nil }
        func count(_ row: JSONValue, _ key: String) -> Int { max(0, row[key]?.int ?? 0) }
        func rows(_ key: String, _ id: String) -> [Row] {
            var seen = Set<String>()
            return (json[key]?.array ?? []).compactMap { row in
                guard let key = row[id]?.string, seen.insert(key).inserted else { return nil }
                return Row(id: key, name: row["name"]?.nonEmptyString ?? key, tokens: count(row, "input") + count(row, "output"),
                           messages: count(row, "messages"))
            }
        }
        self.days = json["days"]?.int ?? asked
        daily = UsageReport(json: .object(["period_days": .number(Double(self.days)), "daily": .array(days.map { day in
            .object(["day": day["day"] ?? .null, "input_tokens": .number(Double(count(day, "input"))),
                     "output_tokens": .number(Double(count(day, "output")))])
        })]), asked: asked)
        models = rows("models", "model")
        bots = rows("bots", "agentId")
        tokens = count(total, "input") + count(total, "output")
        messages = count(total, "messages")
        chats = count(total, "chats")
    }
}

extension HQMacBots {
    static let usageCall = "hq.usage.get"

    /// `bot`: only that one.
    func usage(days: Int, bot: String?) async throws -> HQMacUsage {
        var params: [String: JSONValue] = ["days": .number(Double(days))]
        if let bot { params["agentId"] = .string(bot) }
        let answer = try await ask(Self.usageCall, params)
        guard let usage = HQMacUsage(answer, asked: days) else { throw unread }
        return usage
    }
}
