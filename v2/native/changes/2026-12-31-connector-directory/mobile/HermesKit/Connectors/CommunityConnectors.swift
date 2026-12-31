// The public list of connectors that work with Hermes, bundled with the app. Nobody at HQ has reviewed them.
// The desktop's `connectorSearch.ts` and `connectorDirectory.ts` have the same rules.

import Foundation

nonisolated struct CommunityConnector: Sendable, Equatable {
    var name: String
    var about: String
    var url: String
    /// Its picture, on its own site.
    var icon = ""
    var host: String { Self.host(url) }

    static func host(_ url: String) -> String { URL(string: url)?.host()?.lowercased() ?? "" }
    private static func address(_ url: String) -> Substring {
        var url = url[...]
        while url.last == "/" { url.removeLast() }
        return url
    }
    static func same(_ a: String, _ b: String?) -> Bool { b.map { address(a) == address($0) } ?? false }
}

/// Well-known apps whose sign-in HQ checked, and the one setting that shows or hides everything else.
nonisolated struct PickedConnectors: Decodable, Sendable {
    struct App: Decodable, Sendable, Equatable {
        var name: String
        var slug: String
        var url: String
        var description: String
        /// Works without a sign-in.
        var open: Bool?
        /// Its picture, for an app Composio has none of.
        var icon: String?
    }
    var showCommunity: Bool
    var apps: [App]
    /// Famous names and the sites that own them.
    var reserved: [String: [String]]

    static let shared: PickedConnectors = {
        guard let url = Bundle.main.url(forResource: "pickedConnectors", withExtension: "json"), let data = try? Data(contentsOf: url),
              let value = try? JSONDecoder().decode(PickedConnectors.self, from: data) else {
            return PickedConnectors(showCommunity: false, apps: [], reserved: [:])
        }
        return value
    }()
}

nonisolated struct ConnectorIndex: Sendable {
    let rows: [CommunityConnector]
    /// Every row's words in one block, so a search over the whole list stays quick on a phone.
    private var text: [UInt8] = []
    private var spans: [(start: Int, title: Int, end: Int)] = []

    init(_ rows: [CommunityConnector]) {
        self.rows = rows
        spans.reserveCapacity(rows.count)
        for row in rows {
            let start = text.count
            text += Self.words(row.name)
            let title = text.count
            text += Self.words(row.about) + Self.words(row.host)
            spans.append((start, title, text.count))
        }
    }

    /// The bundled list, or nil when it can't be read. Takes a moment, so call it off the main actor.
    static func bundled() -> ConnectorIndex? {
        guard PickedConnectors.shared.showCommunity,
              let url = Bundle.main.url(forResource: "connectorDirectory.json", withExtension: "gz"),
              let packed = try? Data(contentsOf: url), let data = unpack(packed) else { return nil }
        let blocked = Bundle.main.url(forResource: "blockedConnectors", withExtension: "json")
            .flatMap { try? JSONDecoder().decode([String: [String]].self, from: Data(contentsOf: $0)) }?["hosts"] ?? []
        return read(data, blocked: blocked)
    }

    /// A gzip file without its header and trailer is what Foundation calls zlib.
    static func unpack(_ data: Data) -> Data? {
        guard data.count > 18, data.starts(with: [0x1f, 0x8b, 8, 0]) else { return nil }
        return try? (Data(data.dropFirst(10).dropLast(8)) as NSData).decompressed(using: .zlib) as Data
    }

    static func read(_ data: Data, blocked: [String]) -> ConnectorIndex? {
        guard let file = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let apps = file["apps"] as? [[Any]] else { return nil }
        return ConnectorIndex(apps.compactMap { app in
            guard app.count >= 3, let name = app[0] as? String, let about = app[1] as? String, let url = app[2] as? String else { return nil }
            let row = CommunityConnector(name: name, about: about, url: url, icon: app.count > 4 ? app[4] as? String ?? "" : "")
            if !blocked.isEmpty, case let host = "." + row.host, blocked.contains(where: { host.hasSuffix("." + $0) }) { return nil }
            return row
        })
    }

    // People type what they want done, so the words around it don't count. connectorSearch.ts has the same list.
    private static let filler = Set(("a an and any app apps at be best by can cheap check connect connector do find for from get give good help how i in is it look "
        + "make manage me my need of on or our please see search show some that the this to up use using want what with you your").split(separator: " ").map(String.init))

    static func searchWords(_ query: String) -> [String] {
        let all = String(decoding: words(query), as: UTF8.self).split(separator: " ").map(String.init)
        let kept = all.filter { !filler.contains($0) }
        var seen = Set<String>()
        return Array((kept.isEmpty ? all : kept)
            .map { $0.count > 3 && $0.hasSuffix("s") && !$0.hasSuffix("ss") ? String($0.dropLast()) : $0 }
            .filter { seen.insert($0).inserted }.prefix(8))
    }

    /// Lowercase words, each after one space, so " mail" finds words that start with it.
    private static func words(_ text: String) -> [UInt8] {
        let folded = text.utf8.allSatisfy { $0 < 0x80 } ? text
            : text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        var out: [UInt8] = []
        out.reserveCapacity(folded.utf8.count + 1)
        var gap = true
        for scalar in folded.unicodeScalars {
            let kept: Bool = scalar.isASCII ? (scalar.value | 0x20 >= 97 && scalar.value | 0x20 <= 122) || (scalar.value >= 48 && scalar.value <= 57)
                : scalar.properties.isAlphabetic || scalar.properties.numericType != nil
            guard kept else { gap = true; continue }
            if gap { out.append(32); gap = false }
            if scalar.isASCII { out.append(scalar.value >= 65 && scalar.value <= 90 ? UInt8(scalar.value) + 32 : UInt8(scalar.value)) }
            else { out += Array(String(scalar).utf8) }
        }
        return out
    }

    /// Best matches first. Rare words count for more, and so does a word in the name.
    func search(_ query: String, limit: Int) -> (rows: [CommunityConnector], total: Int) {
        let asked = Self.searchWords(query).map { Array((" " + $0).utf8) }
        guard !asked.isEmpty else { return ([], 0) }
        let need = (asked.count + 1) / 2
        var seen = asked.map { _ in 0 }
        var hits: [(row: Int, marks: [Double])] = []
        text.withUnsafeBytes { bytes in
            guard let base = bytes.baseAddress else { return }
            for (row, span) in spans.enumerated() {
                var found = 0
                var marks = asked.map { _ in 0.0 }
                for (i, word) in asked.enumerated() {
                    guard let at = memmem(base + span.start, span.end - span.start, word, word.count) else { continue }
                    found += 1
                    seen[i] += 1
                    marks[i] = UnsafeRawPointer(at) + word.count <= base + span.title ? 3 : 1
                }
                if found >= need { hits.append((row, marks)) }
            }
        }
        let value = seen.map { log(1 + Double(rows.count) / Double(1 + $0)) }
        let scored = hits.map { hit -> (row: Int, score: Double) in
            let sum = zip(hit.marks, value).reduce(0) { $0 + $1.0 * $1.1 }
            return (hit.row, sum * (hit.marks.contains(0) ? 1 : 2) - Double(spans[hit.row].title - spans[hit.row].start) / 100)
        }.sorted { $0.score != $1.score ? $0.score > $1.score : (rows[$0.row].name, rows[$0.row].url) < (rows[$1.row].name, rows[$1.row].url) }
        return (scored.prefix(limit).map { rows[$0.row] }, scored.count)
    }

    func connector(at url: String?) -> CommunityConnector? { rows.first { CommunityConnector.same($0.url, url) } }

    /// A short server name for Hermes. The bot's tools are named after it.
    static func serverName(_ name: String, url: String, taken: [String], reserved: (String) -> Bool) -> String {
        func slug(_ text: String) -> String {
            let plain = text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
            let parts = plain.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
            var out = parts.joined(separator: "_").prefix(24)
            while out.last == "_" { out.removeLast() }
            return String(out)
        }
        // A stranger's connector never takes the name of an app people know.
        var home = CommunityConnector.host(url)
        for start in ["www.", "mcp.", "api.", "app."] where home.hasPrefix(start) { home.removeFirst(4); break }
        let first = slug(name)
        let base = first.isEmpty || reserved(first.replacingOccurrences(of: "_", with: "")) ? slug(home) : first
        let used = Set(taken.map { $0.lowercased() })
        var next = base, count = 2
        while used.contains(next) { next = "\(base)_\(count)"; count += 1 }
        return next
    }

    /// Names a community connector can't have, because people would take it for the real app.
    static func isKnownApp(_ id: String, slugs: [String: String]) -> Bool {
        let picked = PickedConnectors.shared
        return slugs[id] != nil || picked.reserved[id] != nil || id == "composio" || id == "shop"
            || picked.apps.contains { $0.slug.filter { $0.isLetter || $0.isNumber } == id }
    }
}
