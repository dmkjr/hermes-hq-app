// Tiles of the Bots on the person's own Mac. The board is kept there, in the form Hermes keeps it, so what follows the
// person between Hermes devices (GatewaySync) works as it is: here its reads and writes are put in the Mac's words. A
// tile is named `hq-tile:<id>/<name>`. Only the Mac knows which file that is.

import Foundation

nonisolated enum HQMacTiles {
    private static let whole = #"^hq-tile:(t-[0-9a-f]{32})/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:html|tile\.json)$"#
    private static let alone = #"^\s*(?:`\s*)?MEDIA:\s*`?(hq-tile:t-[0-9a-f]{32}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:html|tile\.json))`?\s*$"#
    private static let live = #"^hq-live://(?:usage|jobs)/[0-9A-Fa-f-]{36}\.tile\.json$"#

    static func id(_ value: String) -> String? { first(whole, in: value) }

    /// The last tile a reply hands over, on a line of its own. In a block of code it is only an example.
    static func value(in reply: String) -> String? {
        guard reply.contains("hq-tile:") else { return nil }
        var fence = "", found: String?
        for line in reply.split(whereSeparator: \.isNewline).map(String.init) {
            if let code = first(#"^\s*(```+|~~~+)"#, in: line) {
                if fence.isEmpty { fence = code }
                else if code.first == fence.first, code.count >= fence.count { fence = "" }
            } else if fence.isEmpty, let value = first(alone, in: line) { found = value }
        }
        return found
    }

    /// A file that can become a tile.
    static func fits(_ path: String) -> Bool { [".html", ".htm", ".tile.json"].contains { path.lowercased().hasSuffix($0) } }

    private static func first(_ pattern: String, in text: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }

    /// What the Mac takes on its board: its Bots' tiles, the live ones and pages of the web. One other thing among them
    /// and it would refuse the whole board.
    static func taken(_ value: String) -> Bool {
        if id(value) != nil || value.range(of: live, options: .regularExpression) != nil { return true }
        guard let url = URL(string: value), ["http", "https"].contains(url.scheme?.lowercased()), url.host() != nil else { return false }
        return url.user == nil && url.password == nil
    }

    static func board(_ envelope: JSONValue) -> JSONValue {
        guard var top = envelope.object, var data = top["data"]?.object, let pins = data["pins"]?.array else { return envelope }
        data["pins"] = .array(pins.filter { $0["value"]?.string.map(taken) == true }.map { pin in
            // The Mac takes a tile only with all of these.
            var pin = pin.object ?? [:]
            for word in ["label", "sessionId", "sessionTitle"] where pin[word]?.string == nil { pin[word] = "" }
            if pin["pinnedAt"]?.double?.isFinite != true { pin["pinnedAt"] = 0 }
            return .object(pin)
        })
        var ids = Set<String>()
        if let pages = data["pages"]?.array { data["pages"] = .array(pages.filter { $0["id"]?.string.map { ids.insert($0).inserted } == true }) }
        top["data"] = .object(data)
        return .object(top)
    }

    /// The documents the Mac keeps, by the key sync knows them by.
    static let documents = ["hermes-hq-sync.pins": "pins", "hermes-hq-sync.tileRequests": "tileRequests"]

    /// The Mac's count of tokens as the app reads one.
    static func usage(_ answer: JSONValue, days: Int) -> JSONValue {
        let total = answer["total"]
        return ["period_days": answer["days"] ?? .number(Double(days)),
                "totals": ["total_input": total?["input"] ?? 0, "total_output": total?["output"] ?? 0,
                           "total_sessions": total?["chats"] ?? total?["sessions"] ?? 0],
                "daily": .array((answer["daily"]?.array ?? []).map { day in
                    ["day": day["day"] ?? .null, "input_tokens": day["input"] ?? 0, "output_tokens": day["output"] ?? 0]
                }),
                "by_model": .array((answer["models"]?.array ?? []).map { row in
                    ["model": row["model"] ?? .null, "input_tokens": row["input"] ?? 0, "output_tokens": row["output"] ?? 0]
                })]
    }
}

/// The board as the Mac last gave it, for a moment it does not answer: a list without it would look like an empty board.
nonisolated final class HQMacBoard: Sendable {
    private let kept = Locked<[String: JSONValue]>([:])
    func keep(_ name: String, _ answer: JSONValue) { kept.mutate { $0[name] = answer } }
    func last(_ name: String) -> JSONValue? { kept.value[name] }
}

extension OpenClawGatewayClient {
    /// The Bots as the app lists them, with the board on the first Bot, where sync looks for it.
    nonisolated func hqWithBoard(_ list: JSONValue) async -> JSONValue {
        guard account.isHQ, HQMacWork.tiles.on(self), var top = list.object, var rows = top["profiles"]?.array,
              let first = rows.firstIndex(where: { $0["is_default"]?.bool == true }), var row = rows[first].object else { return list }
        async let pins = hqDocument("pins")
        async let requests = hqDocument("tileRequests")
        let answers = await ["pins": pins, "tileRequests": requests]
        var meta = row["ui_meta"]?.object ?? [:], revisions: [String: JSONValue] = [:]
        for (key, name) in HQMacTiles.documents {
            guard let answer = answers[name] ?? nil else { continue }
            if let value = answer["value"], !value.isNull { meta[key] = value }
            revisions[key] = answer["revision"] ?? 0
        }
        row["ui_meta"] = .object(meta)
        row["ui_meta_revisions"] = .object(revisions)
        rows[first] = .object(row)
        top["profiles"] = .array(rows)
        return .object(top)
    }

    nonisolated private func hqDocument(_ name: String) async -> JSONValue? {
        guard let answer = try? await openClawRequest("hq.sync.get", params: ["name": .string(name)], timeout: .seconds(15)) else {
            return desk.board.last(name)
        }
        desk.board.keep(name, answer)
        return answer
    }

    /// Saving the board. Nil: not about it. "Saved" is only said when the Mac said so.
    nonisolated func hqTilesCall(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue? {
        guard account.isHQ, method == "profiles.configure", let meta = params["ui_meta"]?.object else { return nil }
        let ours = meta.filter { HQMacTiles.documents[$0.key] != nil }
        guard !ours.isEmpty else { return nil }
        guard HQMacWork.tiles.on(self) else { return ["ok": true, "applied": [:]] }
        for (key, value) in ours {
            guard let name = HQMacTiles.documents[key] else { continue }
            do {
                _ = try await openClawRequest("hq.sync.save", params: [
                    "name": .string(name), "value": name == "pins" ? HQMacTiles.board(value) : value,
                    "expectedRevision": params["ui_meta_expected_revisions"]?[key] ?? 0,
                ], timeout: timeout)
            } catch let error as RPCError where error.openClaw?.code == "CONFLICT" {
                return ["ok": true, "applied": ["ui_meta": false, "ui_meta_conflicts": .object([key: true])]]
            } catch let error as RPCError where error.openClaw?.code == "INVALID_REQUEST" || error.openClaw?.code == "READ_ONLY" {
                return ["ok": true, "applied": [:]]   // the same again would be refused again
            }
        }
        // What else came along goes where it always went.
        let rest = meta.filter { ours[$0.key] == nil }
        guard !rest.isEmpty, var others = params.object else { return ["ok": true, "applied": ["ui_meta": true]] }
        others["ui_meta"] = .object(rest)
        return try await call(method, .object(others), timeout: timeout)
    }

    nonisolated func hqUsage(_ query: [URLQueryItem], timeout: Duration) async throws -> Data? {
        guard hqCan("hq.usage.get") else { return nil }
        let days = min(90, max(1, query.first { $0.name == "days" }?.value.flatMap(Int.init) ?? 30))
        var params: [String: JSONValue] = ["days": .number(Double(days))]
        if let bot = query.first(where: { $0.name == "profile" })?.value, !bot.isEmpty { params["agentId"] = .string(bot) }
        return try HQMacTiles.usage(try await openClawRequest("hq.usage.get", params: .object(params), timeout: timeout), days: days).encoded()
    }

    /// A file of a chat as a tile. The same file is the same tile again.
    nonisolated func hqTile(from path: String, chat: String?) async throws -> String {
        if HQMacTiles.id(path) != nil { return path }
        guard let files = HQMacFiles(self, chat: chat), let chat else { throw MediaLoadError.notFound }
        let answer = try await openClawRequest("hq.tiles.add", params: ["sessionKey": .string(chat), "id": .string(try await files.id(of: path))])
        guard let value = answer["value"]?.string, HQMacTiles.id(value) != nil else { throw MediaLoadError.onMac(HQMacWords.noAnswer) }
        return value
    }
}
