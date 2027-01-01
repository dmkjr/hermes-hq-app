// The task list of the Bots on the person's own Mac. The Mac's tasks are the ones the Tasks page already knows, so what
// the page asks of the add-on on other accounts is asked of the Mac here, in its own words.

import Foundation

nonisolated enum HQMacTasks {
    /// What the Mac keeps of a task. The page may name more, which stands for things this Mac does not have.
    static let fields: Set<String> = ["title", "notes", "who", "bot", "status", "due", "repeat", "section", "position", "starts", "alert",
                                      "priority", "tags", "steps", "chat", "source", "watch", "keep_open"]
    /// Set on a new task by the store, so that one whose answer was lost is not made twice.
    static let once = "idempotency_key"

    /// Shown for a file of a task. The Mac gives its name, never where it is.
    static func path(task: String, item: TodoMade) -> String {
        let name = item.ref.isEmpty ? item.title : item.ref
        return prefix + [task, item.id].map(PagesREST.segment).joined(separator: "/") + "/" + name.replacingOccurrences(of: "/", with: "_")
    }
    static let prefix = "hq-task:"

    static func file(_ path: String) -> (task: String, item: String, name: String)? {
        guard path.hasPrefix(prefix) else { return nil }
        let parts = path.dropFirst(prefix.count).split(separator: "/", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return (parts[0].removingPercentEncoding ?? parts[0], parts[1].removingPercentEncoding ?? parts[1], parts[2])
    }

    /// The lists this device last read, so an older copy of them never deletes one it did not know. Kept over a start of
    /// the app: a change made while the Mac was away may go out before the first read.
    static func listsKey(_ account: String) -> String { "hq.mac.tasks.lists.\(account)" }
    static func note(lists answer: JSONValue, _ account: String) {
        guard let lists = answer["sections"]?.array else { return }
        UserDefaults.standard.set(lists.compactMap { $0["id"]?.string }, forKey: listsKey(account))
    }
    static func lists(_ body: JSONValue, _ account: String) -> [String: JSONValue] {
        var params: [String: JSONValue] = ["sections": body["sections"] ?? []]
        if let known = UserDefaults.standard.stringArray(forKey: listsKey(account)) { params["known"] = .array(known.map(JSONValue.string)) }
        return params
    }
    static var listsChanged: String { hqText("Your lists changed on your Mac. Look at them again, then try once more.") }

    /// The lists were changed there meanwhile: said once, and they are read again.
    static func changedLists(_ error: any Error) -> Bool { (error as? HTTPError)?.status == 409 && PagesREST.reason(error) == listsChanged }

    static func kept(_ body: JSONValue) -> [String: JSONValue] {
        var kept = (body.object ?? [:]).filter { fields.contains($0.key) }
        // The page's word for "the usual Bot". No Bot on a Mac is called that: the Mac picks when none is named.
        if kept["bot"]?.string == "default" { kept["bot"] = nil }
        return kept
    }

    /// In an error without an answer: what to say of it.
    static let words = "hq.mac.words"

    /// The Mac's no, as the store reads it.
    static func error(_ error: any Error) -> any Error {
        guard let rpc = error as? RPCError else { return error }
        // No answer. The store keeps the change and sends it when the Mac is back.
        if rpc.isNotConnected || rpc.isConnectionLost { return URLError(.cannotConnectToHost, userInfo: [words: HQMacWords.unreachable]) }
        if rpc.isTimeout { return URLError(.timedOut, userInfo: [words: HQMacWords.noAnswer]) }
        func http(_ status: Int, _ detail: JSONValue) -> HTTPError {
            HTTPError(status: status, body: (try? JSONValue.object(["detail": detail]).encoded()).map { String(decoding: $0, as: UTF8.self) })
        }
        switch rpc.openClaw?.code {
        case "CONFLICT" where rpc.data?["task"]?.object != nil: return http(409, ["task": rpc.data?["task"] ?? .null])
        case "NOT_FOUND": return http(404, .string(HQMacWords.reason(rpc)))
        default: return http(400, .string(HQMacWords.reason(rpc)))
        }
    }
}

extension OpenClawGatewayClient {
    /// What the pages for Tasks and Tiles ask the usual way.
    nonisolated func hqWorkRest(_ verb: String, _ path: String, query: [URLQueryItem], body: Data?, timeout: Duration) async throws -> Data? {
        guard account.isHQ else { return nil }
        if verb == "GET", path == "/api/analytics/usage" { return try await hqUsage(query, timeout: timeout) }
        return try await hqTasksRest(verb, path, query: query, body: body, timeout: timeout)
    }

    /// What the Tasks page asks. Nil: not about tasks, or not a Mac that has them.
    nonisolated func hqTasksRest(_ verb: String, _ path: String, query: [URLQueryItem], body: Data?, timeout: Duration) async throws -> Data? {
        guard account.isHQ, path == TasksAPI.base || path.hasPrefix(TasksAPI.base + "/") || path == PushPolicy.route + "/status" else { return nil }
        // Before the Mac said what it can, it is only not there yet.
        if openClawHandshake.isPopulated, !HQMacWork.tasks.on(self) { return nil }
        let parts = path.dropFirst(TasksAPI.base.count).split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        let given = body.flatMap { try? JSONValue.parse($0) } ?? [:]
        func ask(_ method: String, _ params: [String: JSONValue]) async throws -> JSONValue {
            try await openClawRequest(method, params: .object(params), timeout: timeout)
        }
        do {
            let answer: JSONValue
            switch (verb, parts.count, parts.first, parts.dropFirst().first) {
            case ("GET", _, _, _) where path == PushPolicy.route + "/status": answer = ["tasks": true]
            case ("GET", 0, _, _):
                let since = query.first { $0.name == "since" }?.value.flatMap(Double.init)
                answer = try await ask("tasks.list", since.map { ["since": .number($0)] } ?? [:])
                HQMacTasks.note(lists: answer, account.id)
            case ("POST", 0, _, _):
                var params: [String: JSONValue] = ["fields": .object(HQMacTasks.kept(given))]
                if let once = given[HQMacTasks.once]?.nonEmptyString { params["idempotencyKey"] = .string(once) }
                answer = try await ask("tasks.create", params)
            case ("GET", 1, "settings", _): answer = try await ask("tasks.settings.get", [:])
            case ("PUT", 1, "settings", _):
                let now = try await ask("tasks.settings.get", [:])
                // The page sends all it has. Only what the person changed goes on, and nothing this Mac does not keep.
                let changed = (given.object ?? [:]).filter { now[$0.key] != nil && now[$0.key] != $0.value }
                answer = changed.isEmpty ? now : try await ask("tasks.settings.set", ["fields": .object(changed)])
            case ("PUT", 1, "sections", _):
                do { answer = try await ask("tasks.sections.set", HQMacTasks.lists(given, account.id)) }
                catch let error as RPCError where error.openClaw?.code == "CONFLICT" {
                    throw HTTPError(status: 409, body: String(decoding: try JSONValue.object(["detail": .string(HQMacTasks.listsChanged)]).encoded(), as: UTF8.self))
                }
                HQMacTasks.note(lists: answer, account.id)
            case ("PATCH", 1, let id?, _):
                answer = try await ask("tasks.update", ["id": .string(id), "rev": given["rev"] ?? 0, "fields": .object(HQMacTasks.kept(given))])
            case ("DELETE", 1, let id?, _): answer = try await ask("tasks.delete", ["id": .string(id)])
            case ("POST", 2, let id?, "attach"):
                answer = try await ask("tasks.attach", (given.object ?? [:]).merging(["id": .string(id)]) { _, id in id })
            case ("DELETE", 3, let id?, "made"): answer = try await ask("tasks.detach", ["id": .string(id), "item": .string(parts[2])])
            case ("POST", 2, "prep-job", _): answer = ["ok": true]   // a Bot there starts nothing by itself for a task
            default: return nil
            }
            return try answer.encoded()
        } catch { throw HQMacTasks.error(error) }
    }

    nonisolated func hqWorkEvent(_ name: String, _ payload: JSONValue) {
        switch name {
        case "tasks.changed": hqYield("tasks.changed", session: "", payload: payload)
        case "hq.tiles.changed":
            // With a tile's id only that tile is new. The board is read again with the list of Bots.
            if payload["tile"]?.nonEmptyString != nil { hqYield(name, session: "", payload: payload) }
            else { hqYield("profiles.changed", session: "", payload: [:]) }
        default: break
        }
    }
}
