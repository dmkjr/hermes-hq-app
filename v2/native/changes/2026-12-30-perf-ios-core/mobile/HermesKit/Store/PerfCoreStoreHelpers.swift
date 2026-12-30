// Shared bounded-LRU, off-main JSON/disk helpers, and bounded concurrency utilities for HQ 2 iOS core stores.
import Foundation

/// Bounded LRU dictionary for per-session/per-agent caches (default ceiling: 256 entries).
nonisolated struct BoundedLRUMap<Key: Hashable & Sendable, Value: Sendable>: Sendable {
    let limit: Int
    private var storage: [Key: (value: Value, tick: UInt64)] = [:]
    private var clock: UInt64 = 0

    init(limit: Int = 256) {
        self.limit = max(1, limit)
    }

    var count: Int { storage.count }
    var isEmpty: Bool { storage.isEmpty }

    func peek(_ key: Key) -> Value? {
        storage[key]?.value
    }

    mutating func get(_ key: Key) -> Value? {
        guard var entry = storage[key] else { return nil }
        clock &+= 1
        entry.tick = clock
        storage[key] = entry
        return entry.value
    }

    mutating func set(_ key: Key, _ value: Value) {
        clock &+= 1
        storage[key] = (value, clock)
        if storage.count > limit {
            evictOldest()
        }
    }

    @discardableResult
    mutating func removeValue(forKey key: Key) -> Value? {
        storage.removeValue(forKey: key)?.value
    }

    mutating func removeAll() {
        storage.removeAll()
        clock = 0
    }

    private mutating func evictOldest() {
        let excess = storage.count - limit
        guard excess > 0 else { return }
        if excess == 1 {
            if let oldest = storage.min(by: { $0.value.tick < $1.value.tick })?.key {
                storage.removeValue(forKey: oldest)
            }
            return
        }
        let victims = storage.sorted { $0.value.tick < $1.value.tick }.prefix(excess)
        for (key, _) in victims {
            storage.removeValue(forKey: key)
        }
    }
}

/// Compact stamp capturing the fields that affect unread classification without triggering on title/tokens/cost churn.
nonisolated struct SessionUnreadStamp: Hashable, Sendable {
    var lastActive: Double?
    var messageCount: Int?
    var lastReadAt: Double?
    var seen: Int?

    init(row: SidebarSessionRow, seen: Int?) {
        self.lastActive = row.lastActive
        self.messageCount = row.messageCount
        self.lastReadAt = row.lastReadAt
        self.seen = seen
    }
}

/// Bounded unread-history read result: `complete` is true when all messages back to `since` (or start of chat) were fetched.
nonisolated struct UnreadHistoryPageResult: Sendable {
    var rows: [JSONValue]
    var complete: Bool
}

/// Off-main (`@concurrent`) JSON decode/encode and disk helpers so Swift 6 default-MainActor callers never stall the UI.
nonisolated enum PerfCoreAsyncCodec {
    @concurrent
    static func parseJSON(_ data: Data) async -> JSONValue? {
        try? JSONValue.parseFast(data)
    }

    @concurrent
    static func parseJSONThrowing(_ data: Data) async throws -> JSONValue {
        try JSONValue.parseFast(data)
    }

    @concurrent
    static func encodeSessionExport(sessionId: String, title: String, row: SidebarSessionRow?, rows: [JSONValue]) async throws -> Data {
        let stamp = ISO8601DateFormatter().string(from: Date())
        var sessionJSON: JSONValue = .null
        if let row, let data = try? JSONEncoder().encode(row), let json = try? JSONValue.parseFast(data) {
            sessionJSON = json
        }
        let payload: JSONValue = [
            "exported_at": .string(stamp),
            "session_id": .string(sessionId),
            "title": .string(title),
            "session": sessionJSON,
            "message_count": .number(Double(rows.count)),
            "messages": .array(rows),
        ]
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(payload)
    }

    @concurrent
    static func readParkedChats(account: GatewayAccount, directory: URL) async -> [ParkedChat] {
        let roster = RosterDisk.read(RosterCacheFile.self, from: RosterDisk.url(directory, RosterDisk.rosterKind, account))
        let state = RosterDisk.read(BotDeviceState.self, from: RosterDisk.url(directory, RosterDisk.botStateKind, account))
        return GatewayNews.parkedChats(roster: roster?.profiles ?? [], state: state)
    }

    @concurrent
    static func readBotFolderConfig(client: any GatewayClient, query: [URLQueryItem]) async -> (ok: Bool, cwd: String?) {
        guard let data = try? await client.configData(query),
              let config = try? JSONValue.parseFast(data) else { return (false, nil) }
        return (true, RosterText.trimmed(config["terminal"]?["cwd"]))
    }

    @concurrent
    static func readBotFolderSession(client: any GatewayClient, path: String, query: [URLQueryItem]) async -> (ok: Bool, cwd: String?) {
        guard let data = try? await client.rest("GET", path, query: query, body: nil),
              let row = try? JSONValue.parseFast(data) else { return (false, nil) }
        return (true, RosterText.trimmed(row["cwd"]))
    }

    @concurrent
    static func decodeShortcutRow(data: Data, key: BotChatShortcut) async throws -> SidebarSessionRow? {
        let json = try JSONValue.parseFast(data)
        var detail = SidebarSessionRow(json: json)
        if json["profile"]?.string == nil && json["profile_name"]?.string == nil { detail?.profile = key.profile }
        return detail.flatMap { $0.profile == key.profile && $0.liveId(where: { $0 == key.id }) != nil ? $0 : nil }
    }
}

/// Bounded parallel task runner (caps active in-flight work at `limit`).
nonisolated enum BoundedParallel {
    static func map<Input: Sendable, Output: Sendable>(
        _ items: [Input],
        limit: Int,
        operation: @escaping @Sendable (Input) async -> Output
    ) async -> [Output] {
        guard !items.isEmpty else { return [] }
        let cap = max(1, min(limit, items.count))
        var results = Array<Output?>(repeating: nil, count: items.count)
        await withChildTasks(of: (Int, Output).self) { group in
            var nextIndex = 0
            func enqueue() {
                guard !Task.isCancelled, nextIndex < items.count else { return }
                let idx = nextIndex
                let item = items[idx]
                nextIndex += 1
                group.addTask {
                    let value = await operation(item)
                    return (idx, value)
                }
            }
            for _ in 0..<cap { enqueue() }
            while let (idx, value) = await group.next() {
                results[idx] = value
                enqueue()
            }
        }
        return results.compactMap { $0 }
    }
}
