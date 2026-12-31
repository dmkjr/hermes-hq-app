// How the messages of HQ on the person's own Mac travel. A Mac names every message it saved by the id it was sent
// under, and says when a reply takes up a message that was written while it worked. Chats use both to keep the same
// order as the Mac.

import Foundation

nonisolated extension HQMac {
    /// A new message's id. It names the message on the Mac too, so sending it again never makes a second one.
    static func newSendId() -> String { "hqm-" + UUID().uuidString.lowercased() }

    private static let bubble = "local-user-hqm-"

    /// Which reply a piece of news is about.
    static let runKey = "hq_run"
    static func naming(_ news: JSONValue, run: JSONValue?) -> JSONValue {
        guard run?.nonEmptyString != nil, var fields = news.object else { return news }
        fields[runKey] = run
        return .object(fields)
    }

    static func bubbleId(_ send: String) -> String { "local-user-" + send }

    /// The send behind a bubble that this app or another device's message put in the chat. Nil for every other message.
    static func sendId(ofBubble id: String) -> String? {
        id.hasPrefix(bubble) || id.hasPrefix(otherBubble) ? String(id.dropFirst("local-user-".count)) : nil
    }

    /// A message from the Mac or another phone, whose id is not one of ours.
    private static let otherBubble = "local-user-hq-other:"
    static func bubbleId(heard send: String) -> String {
        send.hasPrefix("hqm-") ? bubbleId(send) : otherBubble + send
    }
    static func send(_ send: String, isOf id: String) -> Bool { bubbleId(heard: send) == id }

    /// Beside a send's id in `storedInputIds`: the Mac has the message, but no reply took it up yet.
    static let waitingMark = "hq:waiting"

    /// What a reply said below the last message it took up. The Mac always sends the whole reply.
    static func below(_ above: String, in text: String) -> String {
        guard !above.isEmpty, text.hasPrefix(above) else { return text }
        return String(text.dropFirst(above.count).drop { $0.isNewline })
    }

    /// The tools of these Bots that do what a tool of Hermes does go by its name, so a step reads the same in both.
    private static let sameTools = ["run_command": "terminal", "edit_file": "patch", "edit_files": "patch", "fetch_page": "web_extract", "list_files": "search_files",
                                    "remember": "memory", "forget": "memory", "use_skill": "skill_view",
                                    "search_chats": "session_search"]

    static func tool(_ name: String) -> String { sameTools[name] ?? name }

    static func toolArgs(_ name: String, _ args: JSONValue) -> JSONValue {
        guard var fields = args.object else { return args }
        switch name {
        case "fetch_page": fields["urls"] = fields.removeValue(forKey: "url").map { [$0] }
        case "edit_files": fields["path"] = fields["changes"]?.array?.first?["path"]
        default: return args
        }
        return .object(fields)
    }

    /// The fields a history row gets from the Mac's own marks. Rows of other gateways have none.
    static func mark(_ row: inout [String: JSONValue], from message: [String: JSONValue]) {
        guard let sent = message["__openclaw"]?["sent"], let id = sent["id"]?.nonEmptyString else { return }
        let waiting = sent["waiting"]?.bool == true
        row["display_metadata"] = ["submission_ids": .array([.string(id)] + (waiting ? [.string(waitingMark)] : []) + fileMarks(message))]
        // Its place in the chat is not settled, so its number is not either.
        if waiting { row["row_id"] = nil }
    }

    /// The names of files in a message, which the chat shows as lines of text.
    static func fileName(_ block: [String: JSONValue], in message: [String: JSONValue]) -> String? {
        message["__openclaw"]?["sent"] == nil ? nil : block["fileName"]?.nonEmptyString
    }

    /// A reply that could not be finished is a row with nothing but its reason.
    static func failure(_ message: [String: JSONValue]) -> String? {
        message["stopReason"]?.string == "error" ? message["errorMessage"]?.nonEmptyString : nil
    }

    /// Never another product's name when the Mac gives no reason.
    static func withReason(_ payload: JSONValue) -> JSONValue {
        guard payload["state"]?.string == "error", payload["errorMessage"]?.nonEmptyString == nil,
              var fields = payload.object else { return payload }
        fields["errorMessage"] = .string(hqText("The reply could not be finished."))
        return .object(fields)
    }

    /// `hq.sent`: a message the Mac saved, whoever wrote it.
    static func sentEvent(_ message: JSONValue, session: String) -> JSONValue? {
        guard let id = message["__openclaw"]?["sent"]?["id"]?.nonEmptyString,
              var row = OpenClawTranslation.historyPage(sessionKey: session, profile: nil,
                                                        payload: ["messages": .array([message])],
                                                        requestedLimit: nil, requestedOffset: 0)["messages"]?.array?.first?.object
        else { return nil }
        row["row_id"] = nil
        return ["id": .string(id), "waiting": .bool(message["__openclaw"]?["sent"]?["waiting"]?.bool == true),
                "row": .object(row)]
    }
}

extension Hydration {
    /// [hq-mac] Why a stored reply could not be finished.
    nonisolated static let errorKey = "hq_error"
}
